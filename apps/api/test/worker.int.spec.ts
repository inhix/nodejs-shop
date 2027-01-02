import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

import { RedisContainer } from '@testcontainers/redis';
import type { StartedRedisContainer } from '@testcontainers/redis';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { ConfigValidationError, parseConfig } from '../src/config/config.js';
import { outboxEvents } from '../src/platform/outbox/outbox.schema.js';
import { JobRunner } from '../src/platform/queue/job-runner.js';
import { createQueueRedisClient } from '../src/platform/queue/queue-redis.js';
import { HEARTBEAT_TTL_S, hasHeartbeat } from '../src/platform/queue/worker-heartbeat.js';
import { REDIS_CLIENT } from '../src/redis/redis.module.js';
import type { RedisClient } from '../src/redis/redis.module.js';
import { sessions, users } from '../src/users/users.schema.js';
import { WorkerHeartbeat } from '../src/worker/heartbeat.js';
import { JOB_HANDLERS } from '../src/worker/worker.module.js';
import { bootstrapWorker, createWorker } from '../src/worker/worker-bootstrap.js';
import type { StartedWorker } from '../src/worker/worker-bootstrap.js';
import { UNUSED_STORAGE } from './support/config.js';
import { composeImage } from './support/images.js';
import { filesEnding } from './support/source-files.js';
import { cuttableProxy } from './support/tcp-proxy.js';
import { createTestDatabase } from './support/postgres.js';
import type { MigratedDatabase } from './support/postgres.js';

describe('worker process (real Postgres and Redis)', () => {
  let database: MigratedDatabase;
  let redis: StartedRedisContainer;
  let worker: StartedWorker;
  let base: string;

  beforeAll(async () => {
    [database, redis] = await Promise.all([
      createTestDatabase(),
      new RedisContainer(composeImage('redis')).start(),
    ]);
    const config = parseConfig({
      ...UNUSED_STORAGE,
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: database.url,
      REDIS_URL: `redis://${redis.getHost()}:${String(redis.getFirstMappedPort())}`,
    });
    worker = await createWorker(config, { healthPort: 0, drainDelaySeconds: 1 });
    base = `http://127.0.0.1:${String(worker.healthPort)}`;
  });

  afterAll(async () => {
    await worker.app.close();
    await Promise.all([database.stop(), redis.stop()]);
  });

  it('answers its liveness and readiness checks', async () => {
    const live = await fetch(`${base}/health/live`);
    expect(live.status).toBe(200);
    expect(await live.json()).toEqual({ status: 'ok' });

    await expect
      .poll(async () => (await fetch(`${base}/health/ready`)).status, { timeout: 10_000 })
      .toBe(200);
    expect(await (await fetch(`${base}/health/ready`)).json()).toEqual({
      status: 'ok',
      checks: { postgres: 'up', redis: 'up', workers: 'up', schedules: 'up', relay: 'up' },
    });
  });

  it('leaves its sign of life once it is ready (#671)', async () => {
    const client = worker.app.get<RedisClient>(REDIS_CLIENT);
    await client.del('worker:heartbeat'); // the timer may have left one already
    await worker.app.get(WorkerHeartbeat).beat();
    expect(await hasHeartbeat(client)).toBe(true);
    expect(await client.ttl('worker:heartbeat')).toBeGreaterThan(HEARTBEAT_TTL_S - 10);
  });

  it('answers 404 for other paths and 405 for other methods', async () => {
    expect((await fetch(`${base}/health`)).status).toBe(404);
    expect((await fetch(`${base}/health/live`, { method: 'POST' })).status).toBe(405);
  });

  // The list is written by hand: a job left out would compile, and its emails or receipts would
  // silently never happen.
  it('runs every job there is', async () => {
    const jobs: string[] = [];
    for (const file of filesEnding('.job.ts')) {
      const module = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
      for (const exported of Object.values(module)) {
        if (typeof exported === 'function' && 'handle' in Object(exported.prototype)) {
          jobs.push(exported.name);
        }
      }
    }
    const running = worker.app.get<object[]>(JOB_HANDLERS).map((job) => job.constructor.name);
    expect(jobs.length).toBeGreaterThan(40);
    expect(running.sort()).toEqual(jobs.sort());
  });

  it('schedules photo sizes every minute, what is back in stock every two, popular fabrics, session and sealed-token cleanup hourly, outbox, email, cart and support message cleanup daily', async () => {
    const schedulers = await worker.app.get(JobRunner).queue('housekeeping').getJobSchedulers();
    const byKey = (a: { key: string }, b: { key: string }) => a.key.localeCompare(b.key);
    expect(schedulers.map(({ key, every }) => ({ key, every })).sort(byKey)).toEqual([
      { key: 'carts.delete_expired', every: 24 * 60 * 60 * 1000 },
      { key: 'catalog.count_popular_fabrics', every: 60 * 60 * 1000 },
      { key: 'catalog.delete_old_back_in_stock', every: 24 * 60 * 60 * 1000 },
      { key: 'catalog.delete_old_searches', every: 24 * 60 * 60 * 1000 },
      { key: 'catalog.find_back_in_stock', every: 2 * 60 * 1000 },
      { key: 'catalog.make_photo_sizes', every: 60 * 1000 },
      { key: 'catalog.sweep_images', every: 24 * 60 * 60 * 1000 },
      { key: 'notifications.delete_old_emails', every: 24 * 60 * 60 * 1000 },
      { key: 'orders.clear_sealed_tokens', every: 60 * 60 * 1000 },
      { key: 'outbox.delete_published', every: 24 * 60 * 60 * 1000 },
      { key: 'sessions.delete_expired', every: 60 * 60 * 1000 },
      { key: 'support.delete_old_messages', every: 24 * 60 * 60 * 1000 },
    ]);
  });

  it('schedules order expiry every minute and payment reconciliation every 5 minutes', async () => {
    const runner = worker.app.get(JobRunner);
    const every = async (queue: 'orders' | 'payments' | 'inventory') =>
      (await runner.queue(queue).getJobSchedulers())
        .map(({ key, every, pattern, tz }) => ({ key, every, pattern, tz }))
        .sort((a, b) => a.key.localeCompare(b.key));
    expect(await every('orders')).toEqual([
      // #253: the return period ends at night, Kyiv time.
      {
        key: 'orders.complete_delivered',
        every: undefined,
        pattern: '0 4 * * *',
        tz: 'Europe/Kyiv',
      },
      { key: 'orders.expire_unpaid', every: 60 * 1000, pattern: undefined, tz: undefined },
    ]);
    expect(await every('payments')).toEqual([
      // #297: the daily payout check, for the previous Kyiv day.
      { key: 'payments.check_payouts', every: undefined, pattern: '0 6 * * *', tz: 'Europe/Kyiv' },
      // #472 T8: refunds made in a provider's cabinet, away from the hour's other jobs.
      {
        key: 'payments.find_outside_refunds',
        every: undefined,
        pattern: '30 * * * *',
        tz: 'Europe/Kyiv',
      },
      { key: 'payments.reconcile', every: 5 * 60 * 1000, pattern: undefined, tz: undefined },
      // #255: refunds for orders waiting without one, hourly.
      { key: 'payments.refund_missing', every: 60 * 60 * 1000, pattern: undefined, tz: undefined },
    ]);
    expect(await every('inventory')).toEqual([
      {
        key: 'inventory.check_reserved',
        every: 24 * 60 * 60 * 1000,
        pattern: undefined,
        tz: undefined,
      },
    ]);
  });

  it('schedules the nightly shift close (#261) and the late and missing receipts (#423, #472)', async () => {
    const schedulers = await worker.app.get(JobRunner).queue('fiscalization').getJobSchedulers();
    expect(
      schedulers
        .toSorted((a, b) => a.key.localeCompare(b.key))
        .map(({ key, pattern, tz, template }) => ({
          key,
          pattern,
          tz,
          attempts: template?.opts?.attempts,
        })),
    ).toEqual([
      { key: 'fiscalization.close_shift', pattern: '45 23 * * *', tz: 'Europe/Kyiv', attempts: 8 },
      {
        key: 'fiscalization.issue_missing_receipts',
        pattern: '5 * * * *',
        tz: 'Europe/Kyiv',
        attempts: 8,
      },
      {
        key: 'fiscalization.record_late_cod_receipts',
        pattern: '20 */6 * * *',
        tz: 'Europe/Kyiv',
        attempts: 8,
      },
      {
        key: 'fiscalization.report_missing_receipts',
        pattern: '35 8 * * *',
        tz: 'Europe/Kyiv',
        attempts: 8,
      },
    ]);
  });

  it('sends late emails hourly (#476 U2), and looks every minute for requests nobody took (#820)', async () => {
    const schedulers = await worker.app.get(JobRunner).queue('notifications').getJobSchedulers();
    expect(schedulers.map(({ key, every }) => ({ key, every }))).toEqual([
      { key: 'notifications.send_late_emails', every: 60 * 60 * 1000 },
      { key: 'support.remind_waiting', every: 60 * 1000 },
    ]);
  });

  it('relays outbox events while it runs', async () => {
    const thingId = randomUUID();
    const [row] = await database.db
      .insert(outboxEvents)
      .values({
        eventType: 'thing.placed',
        aggregateType: 'thing',
        aggregateId: thingId,
        payload: { thingId },
      })
      .returning({ id: outboxEvents.id });

    await expect
      .poll(
        async () => {
          const [event] = await database.db
            .select({ publishedAt: outboxEvents.publishedAt })
            .from(outboxEvents)
            .where(eq(outboxEvents.id, row?.id ?? ''));
          return event?.publishedAt instanceof Date;
        },
        { timeout: 10_000 },
      )
      .toBe(true);
  });

  it('runs the cleanup job end to end', async () => {
    const [user] = await database.db
      .insert(users)
      .values({
        email: 'worker@example.com',
        passwordHash: 'not a real hash',
        firstName: 'Worker',
        lastName: 'Test',
        role: 'customer',
      })
      .returning({ id: users.id });
    await database.db.insert(sessions).values({
      tokenHash: 'expired-session',
      userId: user?.id ?? '',
      expiresAt: new Date(Date.now() - 1_000),
    });

    await worker.app.get(JobRunner).queue('housekeeping').add('sessions.delete_expired', {});

    await expect
      .poll(async () => (await database.db.select().from(sessions)).length, { timeout: 10_000 })
      .toBe(0);
  });

  // What the staff alert and its email are made from (TM6 of #423).
  it('reports a job that failed for good', async () => {
    await worker.app
      .get(JobRunner)
      .queue('housekeeping')
      .add('sessions.delete_expired', { unexpected: true });

    await expect
      .poll(
        async () => {
          const reports = await database.db
            .select({ payload: outboxEvents.payload })
            .from(outboxEvents)
            .where(eq(outboxEvents.eventType, 'job.failed'));
          return reports.map((report) => report.payload);
        },
        { timeout: 10_000 },
      )
      .toMatchObject([{ queue: 'housekeeping', jobName: 'sessions.delete_expired' }]);
  });

  it('refuses to start on invalid config', async () => {
    await expect(bootstrapWorker({ DATABASE_URL: 'not a url' })).rejects.toBeInstanceOf(
      ConfigValidationError,
    );
  });
});

describe('worker shutdown', () => {
  // Starts its own Redis, so it needs a setup-sized budget, not 30 s.
  it('stops serving health checks once closed', { timeout: 120_000 }, async () => {
    const [database, redis] = await Promise.all([
      createTestDatabase(),
      new RedisContainer(composeImage('redis')).start(),
    ]);
    const heartbeat = vi.spyOn(WorkerHeartbeat.prototype, 'start');
    const { app, healthPort } = await createWorker(
      parseConfig({
        ...UNUSED_STORAGE,
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        DATABASE_URL: database.url,
        REDIS_URL: `redis://${redis.getHost()}:${String(redis.getFirstMappedPort())}`,
      }),
      { healthPort: 0, drainDelaySeconds: 1 },
    );
    expect((await fetch(`http://127.0.0.1:${String(healthPort)}/health/live`)).status).toBe(200);

    // Without it the status page would stay red (#671).
    expect(heartbeat).toHaveBeenCalledOnce();
    heartbeat.mockRestore();

    await app.close();

    await expect(fetch(`http://127.0.0.1:${String(healthPort)}/health/live`)).rejects.toThrow();
    expect(app.get(JobRunner).isRunning()).toBe(false);
    await Promise.all([database.stop(), redis.stop()]);
  });
});

describe('worker starting while Redis is down (#183 I6)', () => {
  it(
    'answers liveness at once, is not ready until Redis is back, then is',
    { timeout: 120_000 },
    async () => {
      const [database, redis] = await Promise.all([
        createTestDatabase(),
        new RedisContainer(composeImage('redis')).start(),
      ]);
      const proxy = cuttableProxy({ host: redis.getHost(), port: redis.getFirstMappedPort() });
      const config = parseConfig({
        ...UNUSED_STORAGE,
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        DATABASE_URL: database.url,
        REDIS_URL: `redis://127.0.0.1:${String(await proxy.listen())}`,
      });
      proxy.refuse();
      try {
        const { app, healthPort } = await createWorker(config, {
          healthPort: 0,
          drainDelaySeconds: 1,
        });
        try {
          const base = `http://127.0.0.1:${String(healthPort)}`;
          expect((await fetch(`${base}/health/live`)).status).toBe(200);
          const notReady = await fetch(`${base}/health/ready`);
          expect(notReady.status).toBe(503);
          expect(await notReady.json()).toMatchObject({ checks: { redis: 'down' } });

          proxy.accept();
          await expect
            .poll(async () => (await fetch(`${base}/health/ready`)).status, { timeout: 30_000 })
            .toBe(200);

          // A second worker on the same health port fails to start and leaves no Redis connection
          // open: the port is taken before anything connects.
          const clients = createQueueRedisClient(
            `redis://${redis.getHost()}:${String(redis.getFirstMappedPort())}`,
          );
          await clients.connect();
          const connected = async () => (await clients.clientList()).length;
          // Ready does not mean every queue connection is open yet: wait until the first
          // worker's count holds still, so a late one of its own is not blamed on the second.
          const settled = async (): Promise<number> => {
            let last = await connected();
            for (let stable = 0; stable < 3;) {
              await new Promise((resolve) => setTimeout(resolve, 200));
              const now = await connected();
              stable = now === last ? stable + 1 : 0;
              last = now;
            }
            return last;
          };
          const before = await settled();
          await expect(createWorker(config, { healthPort, drainDelaySeconds: 1 })).rejects.toThrow(
            /EADDRINUSE/,
          );
          // Not polled: a connection left behind opens only after a moment.
          expect(await settled()).toBe(before);
          await clients.close();
        } finally {
          await app.close();
        }
      } finally {
        proxy.accept();
        await proxy.close();
        await Promise.all([database.stop(), redis.stop()]);
      }
    },
  );
});
