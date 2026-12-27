import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { systemStatusProblemSchema, systemStatusSchema } from '@shop/contracts';
import { RedisContainer } from '@testcontainers/redis';
import type { StartedRedisContainer } from '@testcontainers/redis';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createApp } from '../src/app.factory.js';
import { parseConfig } from '../src/config/config.js';
import { PG_PROBE_POOL } from '../src/database/database.module.js';
import { STATUS_CACHE_MS } from '../src/health/health.controller.js';
import { EVENTS_STUCK_AFTER_MS } from '../src/platform/outbox/outbox-backlog.js';
import { outboxEvents } from '../src/platform/outbox/outbox.schema.js';
import { leaveHeartbeat } from '../src/platform/queue/worker-heartbeat.js';
import { REDIS_CLIENT } from '../src/redis/redis.module.js';
import type { RedisClient } from '../src/redis/redis.module.js';
import { UNUSED_STORAGE } from './support/config.js';
import { composeImage } from './support/images.js';
import { createTestDatabase } from './support/postgres.js';
import type { MigratedDatabase } from './support/postgres.js';

const UP = { postgres: 'up', redis: 'up', worker: 'up', events: 'up' };

// The tests run in order and share containers; the last one stops Redis.
describe('GET /health/status (real Postgres and Redis)', () => {
  let database: MigratedDatabase;
  let redis: StartedRedisContainer;
  let app: NestFastifyApplication;

  beforeAll(async () => {
    [database, redis] = await Promise.all([
      createTestDatabase(),
      new RedisContainer(composeImage('redis')).start(),
    ]);
    app = await createApp(
      parseConfig({
        ...UNUSED_STORAGE,
        LOG_LEVEL: 'silent',
        DATABASE_URL: database.url,
        REDIS_URL: redis.getConnectionUrl(),
      }),
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    // Redis connects in the background.
    await vi.waitUntil(() => app.get<RedisClient>(REDIS_CLIENT).isReady, { timeout: 10_000 });
  });

  afterAll(async () => {
    await app.close();
    await Promise.allSettled([database.stop(), redis.stop()]);
  });

  const get = () => app.inject({ method: 'GET', url: '/health/status' });

  /** The next answer that is not a reused one. */
  async function fresh() {
    await new Promise((resolve) => setTimeout(resolve, STATUS_CACHE_MS + 50));
    return get();
  }

  async function eventWaitingFor(ms: number): Promise<void> {
    const thingId = randomUUID();
    await database.db.insert(outboxEvents).values({
      eventType: 'thing.placed',
      aggregateType: 'thing',
      aggregateId: thingId,
      payload: { thingId },
      createdAt: new Date(Date.now() - ms),
    });
  }

  it('is red, for everyone to read, while no worker is well', async () => {
    // Polled: the first check also opens the database connection, which can take longer than the
    // check's one second while the whole suite starts its containers.
    await expect
      .poll(async () => systemStatusProblemSchema.parse((await get()).json()).checks, {
        timeout: 4 * STATUS_CACHE_MS,
      })
      .toEqual({ ...UP, worker: 'down' });
    expect((await get()).statusCode).toBe(503);
  });

  it('is green once a worker left its sign of life, and events wait only briefly', async () => {
    await leaveHeartbeat(app.get<RedisClient>(REDIS_CLIENT));
    await eventWaitingFor(EVENTS_STUCK_AFTER_MS - 60_000);
    const response = await fresh();
    expect(response.statusCode).toBe(200);
    expect(systemStatusSchema.parse(response.json())).toEqual({ status: 'ok', checks: UP });
  });

  it('is red when an event waits too long, and green again once it is published', async () => {
    await eventWaitingFor(EVENTS_STUCK_AFTER_MS + 1_000);
    const stuck = await fresh();
    expect(stuck.statusCode).toBe(503);
    expect(stuck.json()).toMatchObject({ checks: { ...UP, events: 'down' } });

    await database.db.update(outboxEvents).set({ publishedAt: new Date() });
    expect((await fresh()).statusCode).toBe(200);
  });

  it('asks the database once for many visitors', async () => {
    await new Promise((resolve) => setTimeout(resolve, STATUS_CACHE_MS + 50));
    const query = vi.spyOn(app.get<Pool>(PG_PROBE_POOL), 'query');
    try {
      await Promise.all(Array.from({ length: 20 }, get));
      expect(query).toHaveBeenCalledTimes(2); // Postgres itself, and the oldest event
    } finally {
      query.mockRestore();
    }
  });

  it('is red without Redis, although the API stays ready', async () => {
    await redis.stop();
    const response = await fresh();
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ checks: { ...UP, redis: 'down', worker: 'down' } });
    expect((await app.inject({ method: 'GET', url: '/health/ready' })).statusCode).toBe(200);
  }, 60_000);
});
