import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../src/app.factory.js';
import { bootstrap } from '../src/bootstrap.js';
import { ConfigValidationError, parseConfig } from '../src/config/config.js';
import { UNUSED_STORAGE } from './support/config.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

async function startApp(env: Record<string, string> = {}): Promise<NestFastifyApplication> {
  // No database or Redis needed: the pool connects lazily and Redis in the background.
  const instance = await createApp(
    parseConfig({
      ...UNUSED_STORAGE,
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'postgres://test:test@127.0.0.1:1/test',
      REDIS_URL: 'redis://127.0.0.1:1',
      ...env,
    }),
  );
  await instance.init();
  await instance.getHttpAdapter().getInstance().ready();
  return instance;
}

describe('API (HTTP)', () => {
  let app: NestFastifyApplication;
  /** Behind a trusted proxy at 127.0.0.1, which is where inject() requests come from. */
  let proxied: NestFastifyApplication;

  beforeAll(async () => {
    [app, proxied] = await Promise.all([startApp(), startApp({ TRUST_PROXY: '127.0.0.1' })]);
  });

  afterAll(async () => {
    await Promise.all([app.close(), proxied.close()]);
  });

  it('GET /health/live returns 200 with a generated request ID', async () => {
    const response = await app.inject({ method: 'GET', url: '/health/live' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
    expect(response.headers['x-request-id']).toMatch(UUID);
  });

  it('keeps the request ID a trusted proxy sends', async () => {
    const response = await proxied.inject({
      method: 'GET',
      url: '/health/live',
      headers: { 'x-request-id': 'lb-trace-42' },
    });
    expect(response.headers['x-request-id']).toBe('lb-trace-42');
  });

  it('ignores a request ID sent by anyone else, generating its own (#100)', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/health/live',
      headers: { 'x-request-id': 'chosen-by-a-client' },
    });
    expect(response.headers['x-request-id']).toMatch(UUID);
  });

  it('answers unknown routes with an RFC 9457 problem', async () => {
    const response = await proxied.inject({
      method: 'GET',
      url: '/does-not-exist',
      headers: { 'x-request-id': 'trace-404' },
    });
    expect(response.statusCode).toBe(404);
    expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(response.json()).toMatchObject({
      type: 'about:blank',
      title: 'Not Found',
      status: 404,
      code: 'not_found',
      instance: '/does-not-exist',
      requestId: 'trace-404',
    });
  });

  it('answers a malformed URL with a Problem Details 400 and its request ID (#100)', async () => {
    const response = await app.inject({ method: 'GET', url: '/auth/%E0%A4%A' });
    expect(response.statusCode).toBe(400);
    expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
    const requestId = response.headers['x-request-id'];
    expect(requestId).toMatch(UUID);
    expect(response.json()).toEqual({
      type: 'about:blank',
      title: 'Bad Request',
      status: 400,
      code: 'bad_request',
      detail: 'The URL is malformed.',
      instance: '/auth/%E0%A4%A',
      requestId,
    });
  });
});

describe('bootstrap', () => {
  it('refuses to boot on invalid config', async () => {
    await expect(bootstrap({ PORT: 'not-a-port', LOG_LEVEL: 'silent' })).rejects.toBeInstanceOf(
      ConfigValidationError,
    );
  });
});
