import { createHash } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { parseConfig } from '../../src/config/config.js';
import { inlineScriptHashes } from '../../src/http/api-docs.js';
import { rateLimited, RateLimiter } from '../../src/http/rate-limit/rate-limiter.js';
import { UNUSED_STORAGE } from '../support/config.js';

/** No reachable database or Redis: neither is needed for these routes. */
async function startApp(): Promise<NestFastifyApplication> {
  const app = await createApp(
    parseConfig({
      ...UNUSED_STORAGE,
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'postgres://test:test@127.0.0.1:1/test',
      REDIS_URL: 'redis://127.0.0.1:1',
      API_DOCS_ENABLED: 'true',
    }),
  );
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  return app;
}

/** The API's own policy: JSON is never rendered, so nothing may load and nothing may frame it. */
const DENY_ALL = "default-src 'none';base-uri 'none';form-action 'none';frame-ancestors 'none'";

describe('security headers', () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    app = await startApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it.each([
    ['a route', '/health/live', 200],
    ['an unknown URL (Problem Details)', '/does-not-exist', 404],
  ])('are set on %s', async (_name, url, status) => {
    const response = await app.inject({ method: 'GET', url });
    expect(response.statusCode).toBe(status);
    expect(response.headers).toMatchObject({
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'content-security-policy': DENY_ALL,
      'referrer-policy': 'no-referrer',
      'strict-transport-security': expect.stringContaining('max-age=') as unknown,
    });
  });

  // Fastify answers a malformed URL itself, before helmet's hook: its headers are our own copy.
  it('are the same on a malformed URL as on any other answer (#427 O9)', async () => {
    const own = ['content-type', 'content-length', 'date', 'x-request-id', 'connection'];
    const headersOf = async (url: string, status: number) => {
      const response = await app.inject({ method: 'GET', url });
      expect(response.statusCode).toBe(status);
      return Object.fromEntries(
        Object.entries(response.headers).filter(([name]) => !own.includes(name)),
      );
    };

    expect(await headersOf('/auth/%E0%A4%A', 400)).toEqual(await headersOf('/no-such-url', 404));
  });

  it('are set on a refused request too (#427 TO16)', async () => {
    const limiter = vi
      .spyOn(app.get(RateLimiter), 'consume')
      .mockRejectedValueOnce(rateLimited(1_000));
    const response = await app.inject({ method: 'GET', url: '/does-not-exist' });
    limiter.mockRestore();
    expect(response.statusCode).toBe(429);
    expect(response.headers['content-security-policy']).toBe(DENY_ALL);
  });

  it('let the API docs page load its own script and nothing from elsewhere', async () => {
    const response = await app.inject({ method: 'GET', url: '/docs/' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-frame-options']).toBe('DENY');

    const policy = String(response.headers['content-security-policy']);
    const hashes = inlineScriptHashes(response.body);
    // Scalar starts itself with one inline script; the policy allows exactly that one.
    expect(hashes).toHaveLength(1);
    expect(policy).toContain(`script-src 'self' ${hashes.join(' ')};`);
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("connect-src 'self'");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).not.toMatch(/https?:|\*/);
  });

  it("keep the deny-all policy on the docs' script and document, which are not pages", async () => {
    for (const url of ['/docs/js/scalar.js', '/docs/openapi.json']) {
      const response = await app.inject({ method: 'GET', url });
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-security-policy']).toBe(DENY_ALL);
    }
  });
});

describe('inlineScriptHashes', () => {
  it('hashes the body of each inline script, skipping scripts loaded by src', () => {
    const body = "\n  Scalar.createApiReference('#app', {})\n";
    const html = `<script src="js/scalar.js"></script><script type="text/javascript">${body}</script>`;
    const expected = createHash('sha256').update(body).digest('base64');
    expect(inlineScriptHashes(html)).toEqual([`'sha256-${expected}'`]);
  });
});
