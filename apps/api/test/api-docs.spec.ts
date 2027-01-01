import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../src/app.factory.js';
import { parseConfig } from '../src/config/config.js';
import { readOpenApiDocument } from '../src/http/api-docs.js';
import { UNUSED_STORAGE } from './support/config.js';

/** An app with no reachable database or Redis: neither is needed to serve the docs. */
async function startApp(env: Record<string, string>): Promise<NestFastifyApplication> {
  const app = await createApp(
    parseConfig({
      ...UNUSED_STORAGE,
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'postgres://test:test@127.0.0.1:1/test',
      REDIS_URL: 'redis://127.0.0.1:1',
      ...env,
    }),
  );
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  return app;
}

/** The page itself: Scalar redirects `/docs` here, so its relative links resolve under it. */
const PAGE = '/docs/';

/** Every resource the page itself points to: `src`, `href` and CSS `url(...)`. */
function referencedUrls(html: string): string[] {
  const attributes = [...html.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/g)];
  const cssUrls = [...html.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)];
  return [...attributes, ...cssUrls].map((match) => match[1] ?? '');
}

describe('API docs at /docs', () => {
  describe('when API_DOCS_ENABLED is off (the default outside development)', () => {
    let app: NestFastifyApplication;

    beforeAll(async () => {
      app = await startApp({});
    });

    afterAll(async () => {
      await app.close();
    });

    it.each(['/docs', '/docs/openapi.json'])('does not serve %s', async (url) => {
      const response = await app.inject({ method: 'GET', url });
      expect(response.statusCode).toBe(404);
      expect(response.headers['content-type']).toContain('application/problem+json');
    });
  });

  describe('when API_DOCS_ENABLED is on', () => {
    let app: NestFastifyApplication;

    beforeAll(async () => {
      app = await startApp({ API_DOCS_ENABLED: 'true' });
    });

    afterAll(async () => {
      await app.close();
    });

    it('redirects /docs to /docs/ and serves the Scalar page there', async () => {
      const redirect = await app.inject({ method: 'GET', url: '/docs' });
      expect(redirect.statusCode).toBe(301);
      expect(redirect.headers.location).toBe(PAGE);
      const response = await app.inject({ method: 'GET', url: PAGE });
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toContain('text/html');
    });

    it('loads only resources from this API, never a CDN, font server or proxy', async () => {
      const html = (await app.inject({ method: 'GET', url: PAGE })).body;
      const urls = referencedUrls(html);
      expect(urls.length).toBeGreaterThan(0);
      for (const url of urls.filter((u) => !u.startsWith('data:'))) {
        // Relative paths are ours; anything with a scheme (`https:`) or `//` is not.
        expect(url, `external resource in /docs: ${url}`).not.toMatch(
          /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i,
        );
      }
      expect(html).not.toMatch(/fonts\.scalar\.com|cdn\.jsdelivr\.net|unpkg\.com|request-proxy/);
    });

    it("gives Scalar's script no web fonts to load and no proxy to route requests through", async () => {
      // The script fetches both itself, after the page loads, so the HTML above cannot show them:
      // the fonts would be in the script, the proxy in the configuration it receives.
      const html = (await app.inject({ method: 'GET', url: PAGE })).body;
      const path = referencedUrls(html).find((url) => url.endsWith('.js')) ?? '';
      const script = await app.inject({
        method: 'GET',
        url: new URL(path, `http://api${PAGE}`).pathname,
      });
      expect(script.statusCode).toBe(200);
      for (const host of ['fonts.scalar.com', 'fonts.googleapis.com', 'fonts.gstatic.com']) {
        expect(script.body).not.toContain(host);
      }
      expect(html).not.toContain('proxyUrl');
    });

    it("serves Scalar's script from this API", async () => {
      const html = (await app.inject({ method: 'GET', url: PAGE })).body;
      const script = referencedUrls(html).find((url) => url.endsWith('.js'));
      expect(script).toBeDefined();
      // The page refers to it relative to itself (`js/scalar.js`).
      const path = new URL(script ?? '', `http://api${PAGE}`).pathname;
      expect(path.startsWith(PAGE)).toBe(true);
      const response = await app.inject({ method: 'GET', url: path });
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toContain('javascript');
    });

    it('serves exactly the committed OpenAPI document', async () => {
      const response = await app.inject({ method: 'GET', url: '/docs/openapi.json' });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(JSON.parse(readOpenApiDocument()));
    });
  });
});
