import { randomUUID } from 'node:crypto';

import { Logger } from '@nestjs/common';
import { RedisContainer } from '@testcontainers/redis';
import type { StartedRedisContainer } from '@testcontainers/redis';
import { eq } from 'drizzle-orm';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { createPool } from '../../src/database/database.module.js';
import { createDatabase } from '../../src/database/drizzle.js';
import type { Database } from '../../src/database/drizzle.js';
import { defineEvent, envelopeSchema } from '../../src/platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../../src/platform/outbox/outbox-event.js';
import { OutboxRelay } from '../../src/platform/outbox/outbox-relay.js';
import { outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { OutboxService } from '../../src/platform/outbox/outbox.service.js';
import type { JobHandler } from '../../src/platform/queue/job-handler.js';
import { JobRunner } from '../../src/platform/queue/job-runner.js';
import { QUEUE_PREFIX } from '../../src/platform/queue/queues.js';
import { composeImage } from '../support/images.js';
import { startMigratedDatabase } from '../support/postgres.js';
import { cuttableProxy } from '../support/tcp-proxy.js';
import type { CuttableProxy } from '../support/tcp-proxy.js';

const thingPlaced = defineEvent('thing.placed', z.object({ thingId: z.uuid() }).strict());
type ThingEnvelope = EventEnvelope<{ thingId: string }>;

/** How soon events must flow again; without the fix they waited 5 minutes, then 5 more (#565). */
const BACK_WITHIN = { timeout: 20_000 };

/** The events a consumer ran; `hold`, when set, keeps a run going until it resolves. */
function consumer() {
  const state = { runs: [] as string[], hold: undefined as Promise<void> | undefined };
  const handler: JobHandler<ThingEnvelope> = {
    queue: 'notifications',
    name: 'test.email',
    consumes: thingPlaced,
    schema: envelopeSchema(thingPlaced),
    async handle(envelope) {
      state.runs.push(envelope.eventId);
      await state.hold;
    },
  };
  return { handler, state };
}

// Servers of its own, because it restarts them, each behind a proxy that keeps its port: a
// restarted container gets a new one, unlike a restarted server.
describe('servers that restart or run into trouble (#565)', () => {
  let redis: StartedRedisContainer;
  let redisTarget: { host: string; port: number };
  let redisProxy: CuttableProxy;
  let redisUrl: string;
  let database: Awaited<ReturnType<typeof startMigratedDatabase>>;
  let postgresTarget: { host: string; port: number };
  let postgresProxy: CuttableProxy;
  let pool: Pool;
  let db: Database;
  let runner: JobRunner;
  let relay: OutboxRelay;
  const email = consumer();

  beforeAll(async () => {
    [database, redis] = await Promise.all([
      startMigratedDatabase(),
      new RedisContainer(composeImage('redis')).start(),
    ]);
    redisTarget = { host: redis.getHost(), port: redis.getFirstMappedPort() };
    redisProxy = cuttableProxy(redisTarget);
    redisUrl = `redis://127.0.0.1:${String(await redisProxy.listen())}`;
    postgresTarget = { host: database.container.getHost(), port: database.container.getPort() };
    postgresProxy = cuttableProxy(postgresTarget);
    const url = new URL(database.container.getConnectionUri());
    url.hostname = '127.0.0.1';
    url.port = String(await postgresProxy.listen());
    // The worker's own pool: its handling of dropped connections is part of what is tested.
    pool = createPool(url.toString());
    db = createDatabase(pool);
    runner = new JobRunner([email.handler], { redisUrl, drainDelaySeconds: 1 });
    await runner.start();
    relay = new OutboxRelay(db, runner, [email.handler], { pollMs: 50 });
  });

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    await relay.stop();
    await db.delete(outboxEvents);
    email.state.runs.length = 0;
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await runner.close();
    await pool.end();
    await Promise.all([redisProxy.close(), postgresProxy.close()]);
    await Promise.all([database.stop(), redis.stop()]);
  });

  async function placeThing(): Promise<string> {
    const thingId = randomUUID();
    return db.transaction((tx) =>
      new OutboxService(db).write(
        thingPlaced,
        { aggregateType: 'thing', aggregateId: thingId, payload: { thingId } },
        tx,
      ),
    );
  }

  /** Neither published nor set aside: next in line as soon as Redis takes jobs again. */
  async function expectStillInLine(eventId: string): Promise<void> {
    const [row] = await db
      .select({ published: outboxEvents.publishedAt, setAside: outboxEvents.nextAttemptAt })
      .from(outboxEvents)
      .where(eq(outboxEvents.id, eventId));
    expect(row).toEqual({ published: null, setAside: null });
  }

  it('events flow again after Redis restarts without its scripts', async () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    relay.start();
    const before = await placeThing();
    await expect.poll(() => email.state.runs, BACK_WITHIN).toEqual([before]);

    redisProxy.refuse();
    await redis.restart();
    redisTarget.port = redis.getFirstMappedPort();
    const during = await placeThing();
    redisProxy.accept();

    await expect.poll(() => email.state.runs, BACK_WITHIN).toEqual([before, during]);
    const after = await placeThing();
    await expect.poll(() => email.state.runs, BACK_WITHIN).toEqual([before, during, after]);
    // No event was taken for one Redis refuses.
    expect(error).not.toHaveBeenCalled();
  });

  it('puts missing scripts back by itself, without a new connection', async () => {
    const eventId = await placeThing();
    await redis.executeCliCmd('SCRIPT', ['FLUSH']);

    await expect(relay.publishBatch()).rejects.toThrow();
    await expectStillInLine(eventId);

    expect(await relay.publishBatch()).toBe(1);
    await expect.poll(() => email.state.runs, BACK_WITHIN).toEqual([eventId]);
  });

  it('loads the scripts as soon as the connection is back, before anything is added', async () => {
    const eventId = await placeThing();
    await redis.executeCliCmd('SCRIPT', ['FLUSH']);
    redisProxy.refuse();
    await expect.poll(() => runner.queuesReady(), BACK_WITHIN).toBe(false);
    redisProxy.accept();
    await expect.poll(() => runner.queuesReady(), BACK_WITHIN).toBe(true);

    // The very first pass works.
    expect(await relay.publishBatch()).toBe(1);
    await expect.poll(() => email.state.runs, BACK_WITHIN).toEqual([eventId]);
  });

  it('keeps events in line while Redis is out of memory, and says no pass succeeded', async () => {
    const eventId = await placeThing();
    await redis.executeCliCmd('CONFIG', ['SET', 'maxmemory', '1']);
    try {
      const failedPass = vi.spyOn(relay, 'publishBatch');
      const lastSuccess = relay.sinceLastSuccessMs() ?? 0;
      relay.start();
      await expect.poll(() => failedPass.mock.results.length, BACK_WITHIN).toBeGreaterThan(3);
      await expectStillInLine(eventId);
      // The worker's readiness check goes by this and fails after 2 minutes.
      expect(relay.sinceLastSuccessMs() ?? Infinity).toBeGreaterThan(lastSuccess);
    } finally {
      await redis.executeCliCmd('CONFIG', ['SET', 'maxmemory', '0']);
    }

    await expect.poll(() => email.state.runs, BACK_WITHIN).toEqual([eventId]);
    expect(relay.sinceLastSuccessMs()).toBeLessThan(5_000);
  });

  it('events flow again after Postgres restarts', async () => {
    relay.start();
    const before = await placeThing();
    await expect.poll(() => email.state.runs, BACK_WITHIN).toEqual([before]);

    postgresProxy.cutAll();
    await database.container.restart();
    postgresTarget.port = database.container.getPort();

    // Nobody touched the pool, the relay or the worker: they found their way back.
    const after = await placeThing();
    await expect.poll(() => email.state.runs, BACK_WITHIN).toEqual([before, after]);
  });

  it('another worker runs the job of one that died in the middle of it', async () => {
    const eventId = await placeThing();
    const dying = consumer();
    let release: () => void = () => undefined;
    dying.state.hold = new Promise((resolve) => {
      release = resolve;
    });
    // Its own proxy and queue: once cut off, it is dead as far as Redis can tell.
    const lifeline = cuttableProxy(redisTarget);
    const fiscal = { ...dying.handler, queue: 'fiscalization' as const };
    const first = new JobRunner([fiscal], {
      redisUrl: `redis://127.0.0.1:${String(await lifeline.listen())}`,
      drainDelaySeconds: 1,
    });
    const rescuer = consumer();
    const second = new JobRunner([{ ...rescuer.handler, queue: 'fiscalization' }], {
      redisUrl,
      drainDelaySeconds: 1,
    });
    try {
      await first.start();
      expect(await new OutboxRelay(db, runner, [fiscal]).publishBatch()).toBe(1);
      await expect.poll(() => dying.state.runs, BACK_WITHIN).toEqual([eventId]);
      lifeline.refuse();

      // What 30 seconds without a sign of life do in Redis, without waiting for them.
      const jobId = `${eventId}.test.email`;
      const key = (suffix: string) => `${QUEUE_PREFIX}:fiscalization:${suffix}`;
      await redis.executeCliCmd('DEL', [key(`${jobId}:lock`), key('stalled-check')]);
      await redis.executeCliCmd('SADD', [key('stalled'), jobId]);
      await second.start();

      await expect.poll(() => rescuer.state.runs, BACK_WITHIN).toEqual([eventId]);
      await expect
        .poll(
          async () => (await second.queue('fiscalization').getJob(jobId))?.getState(),
          BACK_WITHIN,
        )
        .toBe('completed');
    } finally {
      release();
      lifeline.accept();
      await Promise.all([first.close(), second.close()]);
      await lifeline.close();
    }
  });
});
