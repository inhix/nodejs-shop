import { createServer } from 'node:net';
import type { AddressInfo, Socket } from 'node:net';

import type { DynamicModule } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createApp } from '../src/app.factory.js';
import { bootstrap } from '../src/bootstrap.js';
import { ConfigValidationError, parseConfig } from '../src/config/config.js';
import { PG_POOL, PG_PROBE_POOL } from '../src/database/database.module.js';
import { REDIS_CLIENT } from '../src/redis/redis.module.js';
import type { RedisClient } from '../src/redis/redis.module.js';
import { createWorker } from '../src/worker/worker-bootstrap.js';
import { WorkerModule } from '../src/worker/worker.module.js';
import { UNUSED_STORAGE } from './support/config.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const CONFIG = parseConfig({
  ...UNUSED_STORAGE,
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL: 'postgres://test:test@127.0.0.1:1/test',
  REDIS_URL: 'redis://127.0.0.1:1',
});

// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- a Nest module needs a class
class BrokenModule {}

const BROKEN: DynamicModule = {
  module: BrokenModule,
  providers: [
    {
      provide: 'BROKEN',
      useFactory: () => {
        throw new Error('cannot be made');
      },
    },
  ],
};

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

describe('a start that fails while the parts are put together (#686 C5)', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['API', () => createApp(CONFIG, BROKEN)],
    ['worker', () => createWorker(CONFIG)],
  ])('%s: is left to runProcess, which reports it', async (_name, start) => {
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const exit = vi.spyOn(process, 'exit').mockReturnValue(undefined as never);
    const abort = vi.spyOn(process, 'abort').mockReturnValue(undefined as never);
    vi.spyOn(WorkerModule, 'forRoot').mockReturnValue(BROKEN);
    await expect(start()).rejects.toThrow('cannot be made');
    expect(exit).not.toHaveBeenCalled();
    expect(abort).not.toHaveBeenCalled();
  });
});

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

  it('ignores a request ID it is sent, even through a trusted proxy (#100, #625)', async () => {
    for (const target of [app, proxied]) {
      const response = await target.inject({
        method: 'GET',
        url: '/health/live',
        headers: { 'x-request-id': 'chosen-by-a-client' },
      });
      expect(response.headers['x-request-id']).toMatch(UUID);
    }
  });

  it('answers unknown routes with an RFC 9457 problem', async () => {
    const response = await app.inject({ method: 'GET', url: '/does-not-exist' });
    expect(response.statusCode).toBe(404);
    expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(response.json()).toMatchObject({
      type: 'about:blank',
      title: 'Not Found',
      status: 404,
      code: 'not_found',
      instance: '/does-not-exist',
      requestId: response.headers['x-request-id'],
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

  // A search can hold an email or a customer's words; error bodies may be logged by callers.
  it('keeps the query string out of problem responses (#141)', async () => {
    const notFound = await app.inject({
      method: 'GET',
      url: '/does-not-exist?email=olena%40example.com',
    });
    expect(notFound.json()).toMatchObject({ status: 404, instance: '/does-not-exist' });
    const malformed = await app.inject({
      method: 'GET',
      url: '/auth/%E0%A4%A?email=olena%40example.com',
    });
    expect(malformed.json()).toMatchObject({ status: 400, instance: '/auth/%E0%A4%A' });
    expect(notFound.body + malformed.body).not.toContain('olena');
  });
});

describe('bootstrap', () => {
  it('refuses to boot on invalid config', async () => {
    await expect(bootstrap({ PORT: 'not-a-port', LOG_LEVEL: 'silent' })).rejects.toBeInstanceOf(
      ConfigValidationError,
    );
  });

  it('listens on the configured host and port (#120)', async () => {
    const port = await freePort();
    const app = await bootstrap({
      ...UNUSED_STORAGE,
      LOG_LEVEL: 'silent',
      DATABASE_URL: 'postgres://test:test@127.0.0.1:1/test',
      REDIS_URL: 'redis://127.0.0.1:1',
      HOST: '127.0.0.1',
      PORT: String(port),
    });
    try {
      expect(app.getHttpServer().address()).toMatchObject({ address: '127.0.0.1', port });
    } finally {
      await app.close();
    }
  });
});

// ECS stops a task with SIGTERM: the app must close the server (in-flight requests finish),
// then the pools and Redis. Each step was removable with every test green (#120, E4).
describe('shutdown', () => {
  it('handles SIGTERM, and closing ends both pools and Redis', async () => {
    const before = process.listenerCount('SIGTERM');
    const app = await startApp();
    expect(process.listenerCount('SIGTERM')).toBeGreaterThan(before);
    const pools = [app.get<Pool>(PG_POOL), app.get<Pool>(PG_PROBE_POOL)];
    const redis = app.get<RedisClient>(REDIS_CLIENT);

    await app.close();

    expect(pools.map((pool) => pool.ended)).toEqual([true, true]);
    expect(redis.isOpen).toBe(false);
    expect(process.listenerCount('SIGTERM')).toBe(before);
  });
});

describe('GET /health/ready', () => {
  it('answers 503 within its time limit when Postgres accepts but never answers (#120)', async () => {
    // Takes connections and never replies, like a database stuck mid-failover.
    const sockets = new Set<Socket>();
    const silent = createServer((socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
    });
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const { port } = silent.address() as AddressInfo;
    const app = await startApp({
      DATABASE_URL: `postgres://test:test@127.0.0.1:${String(port)}/test`,
    });
    try {
      const started = Date.now();
      const response = await app.inject({ method: 'GET', url: '/health/ready' });
      expect(response.statusCode).toBe(503);
      // The probe's limit is 1 s; without it the pool's 5 s connect timeout would decide.
      expect(Date.now() - started).toBeLessThan(2_500);
    } finally {
      // Hang up first: the pool waits for its pending connection before it can end.
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => silent.close(resolve));
      await app.close();
    }
  });
});

/** A port nothing listens on right now. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
