import { randomUUID } from 'node:crypto';

import { Logger } from '@nestjs/common';
import { RedisContainer } from '@testcontainers/redis';
import type { StartedRedisContainer } from '@testcontainers/redis';
import { eq, isNull, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { defineEvent, envelopeSchema } from '../../src/platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../../src/platform/outbox/outbox-event.js';
import { OUTBOX_RELAY_DEFAULTS, OutboxRelay } from '../../src/platform/outbox/outbox-relay.js';
import {
  OUTBOX_RETENTION_BATCH,
  OutboxRetentionJob,
} from '../../src/platform/outbox/outbox-retention.job.js';
import { outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { OutboxService } from '../../src/platform/outbox/outbox.service.js';
import { requeueEvents } from '../../src/platform/outbox/requeue-events.js';
import type { JobHandler } from '../../src/platform/queue/job-handler.js';
import { JobRunner } from '../../src/platform/queue/job-runner.js';
import { users } from '../../src/users/users.schema.js';
import { composeImage } from '../support/images.js';
import { whileRowsLocked } from '../support/locks.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { cuttableProxy } from '../support/tcp-proxy.js';
import type { CuttableProxy } from '../support/tcp-proxy.js';

const thingPlaced = defineEvent('thing.placed', z.object({ thingId: z.uuid() }).strict());
const thingIgnored = defineEvent('thing.ignored', z.object({ thingId: z.uuid() }).strict());

type ThingEnvelope = EventEnvelope<{ thingId: string }>;

/** A consumer that records what it ran and can be told to fail an event's first attempt. */
function consumer(name: string, queue: 'notifications' | 'fiscalization', attempts?: number) {
  const runs: ThingEnvelope[] = [];
  const failFirst = new Set<string>();
  const handler: JobHandler<ThingEnvelope> = {
    queue,
    name,
    consumes: thingPlaced,
    schema: envelopeSchema(thingPlaced),
    ...(attempts !== undefined && { attempts }),
    handle(envelope, context) {
      runs.push(envelope);
      if (context.attempt === 1 && failFirst.has(envelope.eventId)) {
        return Promise.reject(new Error('first attempt fails on purpose'));
      }
      return Promise.resolve();
    },
  };
  return { handler, runs, failFirst };
}

const DAY_MS = 24 * 60 * 60 * 1000;

describe('transactional outbox (real Postgres and Redis)', () => {
  let database: MigratedDatabase;
  let redis: StartedRedisContainer;
  let proxy: CuttableProxy;
  let redisUrl: string;
  let outbox: OutboxService;
  let runner: JobRunner;
  let relay: OutboxRelay;
  // Two consumers in one queue: their jobs must not share an ID, or one would be dropped.
  const email = consumer('test.email', 'notifications');
  const sms = consumer('test.sms', 'notifications');
  // Asks for more attempts than the default, as fiscal receipts do (ADR 0021).
  const receipt = consumer('test.receipt', 'fiscalization', 12);
  const allHandlers = [email.handler, sms.handler, receipt.handler];

  beforeAll(async () => {
    [database, redis] = await Promise.all([
      createTestDatabase(),
      new RedisContainer(composeImage('redis')).start(),
    ]);
    proxy = cuttableProxy({ host: redis.getHost(), port: redis.getFirstMappedPort() });
    redisUrl = `redis://127.0.0.1:${String(await proxy.listen())}`;
    outbox = new OutboxService(database.db);
    const handlers = allHandlers;
    runner = new JobRunner(handlers, {
      redisUrl,
      drainDelaySeconds: 1,
      defaultJobOptions: { attempts: 3, backoff: { type: 'fixed', delay: 20 } },
    });
    await runner.start();
    relay = new OutboxRelay(database.db, runner, handlers, { pollMs: 50, addTimeoutMs: 500 });
  });

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    proxy.accept();
    await database.db.delete(outboxEvents);
    email.runs.length = 0;
    sms.runs.length = 0;
    receipt.runs.length = 0;
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await runner.close();
    await proxy.close();
    await Promise.all([database.stop(), redis.stop()]);
  });

  /** Writes `thing.placed` in its own committed transaction; returns the event ID. */
  async function placeThing(thingId = randomUUID()): Promise<string> {
    return database.db.transaction((tx) =>
      outbox.write(
        thingPlaced,
        { aggregateType: 'thing', aggregateId: thingId, payload: { thingId } },
        tx,
      ),
    );
  }

  async function publishedAt(eventId: string): Promise<Date | null | undefined> {
    const [row] = await database.db
      .select({ publishedAt: outboxEvents.publishedAt })
      .from(outboxEvents)
      .where(eq(outboxEvents.id, eventId));
    return row?.publishedAt;
  }

  async function nextAttemptAt(eventId: string): Promise<Date | null | undefined> {
    const [row] = await database.db
      .select({ nextAttemptAt: outboxEvents.nextAttemptAt })
      .from(outboxEvents)
      .where(eq(outboxEvents.id, eventId));
    return row?.nextAttemptAt;
  }

  /** Makes both of `thing.placed`'s queues refuse any add carrying one of these events. */
  function refuseEvents(bad: ReadonlySet<string>) {
    return (['notifications', 'fiscalization'] as const).map((queue) => {
      const real = runner.queue(queue);
      const addBulk = real.addBulk.bind(real);
      return vi
        .spyOn(real, 'addBulk')
        .mockImplementation((jobs) =>
          jobs.some((job) => bad.has((job.data as { eventId: string }).eventId))
            ? Promise.reject(new Error('Job data rejected'))
            : addBulk(jobs),
        );
    });
  }

  const idsOf = (runs: readonly ThingEnvelope[]) => runs.map((run) => run.eventId);

  /** Until no job waits, runs or waits for a retry (#183 TI6: instead of a fixed sleep). */
  async function queuesIdle(): Promise<void> {
    const pending = async () => {
      let total = 0;
      for (const name of ['notifications', 'fiscalization'] as const) {
        const counts = await runner.queue(name).getJobCounts('waiting', 'active', 'delayed');
        total += Object.values(counts).reduce((sum, count) => sum + count, 0);
      }
      return total;
    };
    await expect.poll(pending, { timeout: 10_000 }).toBe(0);
  }

  describe('requeue-events (#589)', () => {
    const HOUR_MS = 60 * 60 * 1000;

    async function requeue(...argv: string[]) {
      const out: string[] = [];
      const errors: string[] = [];
      const io = {
        out: (line: string) => out.push(line),
        error: (line: string) => errors.push(line),
      };
      const code = await requeueEvents(argv, io, database.db);
      return { code, out: out.join('\n'), errors: errors.join('\n') };
    }

    const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

    /** An event whose jobs ran, queued `hoursAgo`. */
    async function finished(hoursAgo: number): Promise<string> {
      const eventId = await placeThing();
      await relay.publishBatch();
      await expect
        .poll(() => receipt.runs.some((run) => run.eventId === eventId), { timeout: 10_000 })
        .toBe(true);
      await queuesIdle();
      await database.db
        .update(outboxEvents)
        .set({ publishedAt: new Date(Date.now() - hoursAgo * HOUR_MS) })
        .where(eq(outboxEvents.id, eventId));
      return eventId;
    }

    it('brings back the jobs Redis lost, from that time on only', async () => {
      const [old, recent] = [await finished(3), await finished(1)];
      for (const { runs } of [email, sms, receipt]) runs.length = 0;
      for (const queue of ['notifications', 'fiscalization'] as const) {
        await runner.queue(queue).obliterate({ force: true });
      }

      expect(await requeue('--since', ago(2 * HOUR_MS), '--yes')).toMatchObject({
        code: 0,
        out: '1 events will be queued again. The worker must be running.',
      });
      expect(await publishedAt(recent)).toBeNull();
      expect(await publishedAt(old)).toBeInstanceOf(Date);
      expect(await relay.publishBatch()).toBe(1);

      await expect
        .poll(() => [email, sms, receipt].map(({ runs }) => idsOf(runs)), { timeout: 10_000 })
        .toEqual([[recent], [recent], [recent]]);
    });

    it('does not run a job again that Redis still has', async () => {
      const eventId = await finished(1);
      expect((await requeue('--since', ago(2 * HOUR_MS), '--yes')).code).toBe(0);
      expect(await relay.publishBatch()).toBe(1);
      await queuesIdle();
      expect(idsOf(email.runs)).toEqual([eventId]);
      expect(idsOf(receipt.runs)).toEqual([eventId]);
    });

    it('only counts without --yes', async () => {
      const eventId = await finished(1);
      const { code, out } = await requeue('--since', ago(2 * HOUR_MS));
      expect(code).toBe(0);
      expect(out).toMatch(/^ +1 {2}thing\.placed\n1 events since .+ Nothing changed; add --yes\.$/);
      expect(await publishedAt(eventId)).toBeInstanceOf(Date);
    });

    it.each([
      ['no time', ['--yes']],
      ['a time without its zone', ['--since', ago(12 * HOUR_MS).replace('Z', ''), '--yes']],
      ['more than a day', ['--since', ago(25 * HOUR_MS), '--yes']],
      ['the future', ['--since', ago(-HOUR_MS), '--yes']],
      ['an unknown option', ['--since', ago(HOUR_MS), '--all']],
    ])('refuses %s and changes nothing', async (_name, argv) => {
      const eventId = await finished(1);
      const { code, errors } = await requeue(...argv);
      expect(code).toBe(2);
      expect(errors).toContain('Usage:');
      expect(await publishedAt(eventId)).toBeInstanceOf(Date);
    });
  });

  it('delivers a committed event to every consumer, with its envelope', async () => {
    const thingId = randomUUID();
    const eventId = await placeThing(thingId);

    expect(await relay.publishBatch()).toBe(1);

    await expect
      .poll(() => [email.runs.length, sms.runs.length, receipt.runs.length], { timeout: 10_000 })
      .toEqual([1, 1, 1]);
    const occurredAt = email.runs[0]?.occurredAt ?? '';
    expect(email.runs[0]).toEqual({
      eventId,
      type: 'thing.placed',
      aggregateType: 'thing',
      aggregateId: thingId,
      occurredAt,
      payload: { thingId },
    });
    // When the producer wrote it: a real ISO time from the last minute.
    expect(Date.now() - Date.parse(occurredAt)).toBeLessThan(60_000);
    expect(await publishedAt(eventId)).toBeInstanceOf(Date);
    // One job per consumer, its ID `<event>.<consumer>`, so a re-add of the same event is
    // ignored by BullMQ (ADR 0018).
    expect(await runner.queue('notifications').getJob(`${eventId}.test.email`)).toBeDefined();
    expect(await runner.queue('notifications').getJob(`${eventId}.test.sms`)).toBeDefined();
    expect(await runner.queue('fiscalization').getJob(`${eventId}.test.receipt`)).toBeDefined();
    // A consumer's own attempts reach its job; the others keep the default (#259).
    const receiptJob = await runner.queue('fiscalization').getJob(`${eventId}.test.receipt`);
    const emailJob = await runner.queue('notifications').getJob(`${eventId}.test.email`);
    expect(receiptJob?.opts.attempts).toBe(12);
    expect(emailJob?.opts.attempts).not.toBe(12);
  });

  it('publishes nothing for a transaction that rolled back', async () => {
    await expect(
      database.db.transaction(async (tx) => {
        const thingId = randomUUID();
        await outbox.write(
          thingPlaced,
          { aggregateType: 'thing', aggregateId: thingId, payload: { thingId } },
          tx,
        );
        throw new Error('the state change failed');
      }),
    ).rejects.toThrow('the state change failed');

    expect(await relay.publishBatch()).toBe(0);
    expect(await database.db.select().from(outboxEvents)).toEqual([]);
  });

  it('rejects an invalid payload, rolling back the producer’s state change', async () => {
    await expect(
      database.db.transaction(async (tx) => {
        await tx.insert(users).values({
          email: 'producer@example.com',
          passwordHash: 'not a real hash',
          firstName: 'Producer',
          lastName: 'Test',
          role: 'customer',
        });
        await outbox.write(
          thingPlaced,
          // A wrong payload, as a bug would write it; the type system is bypassed on purpose.
          { aggregateType: 'thing', aggregateId: randomUUID(), payload: { thingId: 'not-a-uuid' } },
          tx,
        );
      }),
    ).rejects.toThrow('Invalid payload for event thing.placed: thingId: invalid_format');

    expect(
      await database.db.select().from(users).where(eq(users.email, 'producer@example.com')),
    ).toEqual([]);
  });

  it('retries each consumer on its own', async () => {
    const eventId = await placeThing();
    email.failFirst.add(eventId);

    await relay.publishBatch();

    await expect.poll(() => idsOf(email.runs), { timeout: 10_000 }).toEqual([eventId, eventId]);
    await expect.poll(() => idsOf(sms.runs), { timeout: 10_000 }).toEqual([eventId]);
    expect(idsOf(receipt.runs)).toEqual([eventId]);
  });

  it('marks an event nobody consumes as published, adding no job', async () => {
    const thingId = randomUUID();
    const eventId = await database.db.transaction((tx) =>
      outbox.write(
        thingIgnored,
        { aggregateType: 'thing', aggregateId: thingId, payload: { thingId } },
        tx,
      ),
    );

    expect(await relay.publishBatch()).toBe(1);
    expect(await publishedAt(eventId)).toBeInstanceOf(Date);
    expect(await runner.queue('notifications').getJob(`${eventId}.test.email`)).toBeUndefined();
    expect(await runner.queue('fiscalization').getJob(`${eventId}.test.receipt`)).toBeUndefined();
  });

  it('adds nothing twice when a pass dies after adding jobs but before marking them', async () => {
    const eventId = await placeThing();
    // Make the pass's last step fail, as a crash between Redis and the commit would.
    await database.pool.query(`
      CREATE FUNCTION test_fail_outbox_update() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'marking published failed on purpose (test)'; END $$;
      CREATE TRIGGER test_fail_outbox_update BEFORE UPDATE ON outbox_events
      FOR EACH ROW EXECUTE FUNCTION test_fail_outbox_update();`);
    try {
      await expect(relay.publishBatch()).rejects.toThrow();
      expect(await publishedAt(eventId)).toBeNull();
    } finally {
      await database.pool.query(`
        DROP TRIGGER test_fail_outbox_update ON outbox_events;
        DROP FUNCTION test_fail_outbox_update();`);
    }

    expect(await relay.publishBatch()).toBe(1);

    await expect
      .poll(() => [email.runs.length, receipt.runs.length], { timeout: 10_000 })
      .toEqual([1, 1]);
    // A duplicate would have been added with the pass: once nothing is left to run, none ran.
    await queuesIdle();
    expect(idsOf(email.runs)).toEqual([eventId]);
    expect(idsOf(receipt.runs)).toEqual([eventId]);
  });

  it('publishes each event exactly once with two relays running at once', async () => {
    const eventIds = [];
    for (let i = 0; i < 30; i += 1) eventIds.push(await placeThing());
    const other = new OutboxRelay(database.db, runner, allHandlers, {
      batchSize: 7,
    });
    const small = new OutboxRelay(database.db, runner, allHandlers, {
      batchSize: 7,
    });

    const drain = async (r: OutboxRelay) => {
      let total = 0;
      for (;;) {
        const published = await r.publishBatch();
        if (published === 0) return total;
        total += published;
      }
    };
    const [first, second] = await Promise.all([drain(small), drain(other)]);

    expect(first + second).toBe(30);
    await expect.poll(() => email.runs.length, { timeout: 10_000 }).toBe(30);
    await queuesIdle();
    expect(new Set(idsOf(email.runs))).toEqual(new Set(eventIds));
    expect(email.runs.length).toBe(30);
  });

  it('keeps events while Redis is down and publishes them once it is back', async () => {
    const eventId = await placeThing();
    proxy.refuse();

    await expect(relay.publishBatch()).rejects.toThrow();
    expect(await publishedAt(eventId)).toBeNull();

    proxy.accept();
    await expect.poll(() => relay.publishBatch().catch(() => 0), { timeout: 15_000 }).toBe(1);
    await expect.poll(() => idsOf(email.runs), { timeout: 15_000 }).toEqual([eventId]);
  });

  it('runs on its own once started, and stops cleanly', async () => {
    relay.start();
    try {
      const eventId = await placeThing();
      await expect.poll(() => idsOf(receipt.runs), { timeout: 10_000 }).toEqual([eventId]);
    } finally {
      await relay.stop();
    }
  });

  it('logs an error when events have waited too long', async () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const thingId = randomUUID();
    await database.db.insert(outboxEvents).values({
      eventType: 'thing.placed',
      aggregateType: 'thing',
      aggregateId: thingId,
      payload: { thingId },
      createdAt: sql`now() - interval '10 minutes'`,
    });

    const age = await relay.checkBacklog();

    expect(age).toBeGreaterThanOrEqual(10 * 60_000);
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]?.[1]).toContain('not being published');
  });

  it('stays quiet about a backlog younger than the limit', async () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const fresh = new OutboxRelay(database.db, runner, [], {});
    await placeThing();

    expect(await fresh.checkBacklog()).toBeLessThan(60_000);
    expect(error).not.toHaveBeenCalled();
  });

  describe('batches and limits (#183 TI6)', () => {
    /** Unpublished events nobody consumes: the relay marks them published and adds no job. */
    async function waiting(count: number): Promise<void> {
      for (let i = 0; i < count; i += 1) {
        await database.db.transaction((tx) =>
          outbox.write(
            thingIgnored,
            {
              aggregateType: 'thing',
              aggregateId: randomUUID(),
              payload: { thingId: randomUUID() },
            },
            tx,
          ),
        );
      }
    }
    const unpublished = () => database.db.$count(outboxEvents, isNull(outboxEvents.publishedAt));

    it('keeps the ADR 0018 defaults', () => {
      expect(OUTBOX_RELAY_DEFAULTS).toEqual({
        pollMs: 1_000,
        batchSize: 100,
        addTimeoutMs: 5_000,
        stuckAfterMs: 5 * 60_000,
        refusedRetryMs: 5 * 60_000,
      });
    });

    it('publishes at most a batch per pass', async () => {
      await waiting(OUTBOX_RELAY_DEFAULTS.batchSize + 3);
      const relayed = new OutboxRelay(database.db, runner, [], {});

      expect(await relayed.publishBatch()).toBe(OUTBOX_RELAY_DEFAULTS.batchSize);
      expect(await unpublished()).toBe(3);
    });

    it(
      'goes again at once after a full batch, without waiting for the poll',
      { timeout: 30_000 },
      async () => {
        await waiting(12);
        // Everything published well inside one poll: only the full-batch rule explains that.
        // (stop() then waits out the last pause, so the poll is not longer than it must be.)
        const relayed = new OutboxRelay(database.db, runner, [], { batchSize: 5, pollMs: 8_000 });
        relayed.start();
        try {
          await expect.poll(unpublished, { timeout: 4_000 }).toBe(0);
        } finally {
          await relayed.stop();
        }
      },
    );

    it('skips an event another relay holds, instead of waiting for it', async () => {
      await waiting(2);
      const [held] = await database.db
        .select({ id: outboxEvents.id })
        .from(outboxEvents)
        .orderBy(outboxEvents.createdAt)
        .limit(1);
      const relayed = new OutboxRelay(database.db, runner, [], {});

      const published = await whileRowsLocked(
        database.db,
        (tx) =>
          tx
            .select()
            .from(outboxEvents)
            .where(eq(outboxEvents.id, held?.id ?? ''))
            .for('update'),
        () => relayed.publishBatch(),
      );

      expect(published).toBe(1);
      expect(await publishedAt(held?.id ?? '')).toBeNull();
    });

    it('stays quiet about a 4-minute backlog and raises the alarm at 6 minutes', async () => {
      const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const relayed = new OutboxRelay(database.db, runner, [], {});
      const event = (minutes: number) => {
        const thingId = randomUUID();
        return database.db.insert(outboxEvents).values({
          eventType: 'thing.placed',
          aggregateType: 'thing',
          aggregateId: thingId,
          payload: { thingId },
          createdAt: sql`now() - make_interval(mins => ${minutes})`,
        });
      };

      await event(4);
      await relayed.checkBacklog();
      expect(error).not.toHaveBeenCalled();

      await event(6);
      await relayed.checkBacklog();
      expect(error).toHaveBeenCalledTimes(1);
    });
  });

  it('a row Redis refuses for good does not hold back the newer ones (#183 I10)', async () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const bad = await placeThing();
    const good = [await placeThing(), await placeThing()];
    for (const queue of ['notifications', 'fiscalization'] as const) {
      const real = runner.queue(queue);
      const addBulk = real.addBulk.bind(real);
      vi.spyOn(real, 'addBulk').mockImplementation((jobs) =>
        jobs.some((job) => (job.data as { eventId: string }).eventId === bad)
          ? Promise.reject(new Error('Job data rejected'))
          : addBulk(jobs),
      );
    }

    expect(await relay.publishBatch()).toBe(2);

    expect(await publishedAt(bad)).toBeNull();
    for (const id of good) expect(await publishedAt(id)).not.toBeNull();
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: bad }),
      'Outbox event could not be queued; newer events go on without it',
    );
    // Set aside for 5 minutes, so it does not come back at the front of every pass (#230).
    const waitMs = ((await nextAttemptAt(bad))?.getTime() ?? 0) - Date.now();
    expect(waitMs).toBeGreaterThan(4 * 60_000);
    expect(waitMs).toBeLessThanOrEqual(5 * 60_000);
  });

  it('a full batch of refused rows does not stop newer events (#230)', async () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const bad: string[] = [];
    for (let i = 0; i < OUTBOX_RELAY_DEFAULTS.batchSize + 1; i += 1) bad.push(await placeThing());
    const good = await placeThing();
    refuseEvents(new Set(bad));

    // The first pass holds only refused rows: it sets them aside instead of failing (Q3).
    expect(await relay.publishBatch()).toBe(0);
    // The second gets past them to the newer event.
    expect(await relay.publishBatch()).toBe(1);

    expect(await publishedAt(good)).not.toBeNull();
    for (const id of bad) {
      expect(await publishedAt(id)).toBeNull();
      expect(await nextAttemptAt(id)).not.toBeNull();
    }
    // Each refused row is logged once, not once per pass.
    expect(error).toHaveBeenCalledTimes(bad.length);
  });

  it('tries a set-aside row again only once its time has come (#230)', async () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const bad = await placeThing();
    const adds = refuseEvents(new Set([bad]));
    expect(await relay.publishBatch()).toBe(0);
    const callsAfterFirst = adds.map((add) => add.mock.calls.length);

    // Before its time: not selected, so no add and no new log.
    expect(await relay.publishBatch()).toBe(0);
    expect(adds.map((add) => add.mock.calls.length)).toEqual(callsAfterFirst);
    expect(error).toHaveBeenCalledTimes(1);

    // Its time has come and Redis takes it now: published.
    for (const add of adds) add.mockRestore();
    await database.db
      .update(outboxEvents)
      .set({ nextAttemptAt: new Date(Date.now() - 1_000) })
      .where(eq(outboxEvents.id, bad));
    expect(await relay.publishBatch()).toBe(1);
    expect(await publishedAt(bad)).not.toBeNull();
  });

  describe('when Redis is down or slow (#183 I3)', () => {
    it('adds nothing while the queue connection is down, then catches up', async () => {
      const eventId = await placeThing();
      const fresh = new OutboxRelay(database.db, runner, allHandlers, {
        pollMs: 20,
        addTimeoutMs: 50,
      });
      const addBulk = vi.spyOn(runner.queue('notifications'), 'addBulk');
      proxy.refuse();
      await expect.poll(() => runner.queuesReady(), { timeout: 5_000 }).toBe(false);

      const passes = vi.spyOn(runner, 'queuesReady');

      fresh.start();
      try {
        // Each skipped pass asks whether the queues are ready: wait for ten, not a fixed time.
        await expect.poll(() => passes.mock.calls.length, { timeout: 5_000 }).toBeGreaterThan(10);
        // Without the check, each of those passes would have buffered another add.
        expect(addBulk).not.toHaveBeenCalled();
        expect(await publishedAt(eventId)).toBeNull();
        // Redis down is not a refusal: nothing is set aside (#230).
        expect(await nextAttemptAt(eventId)).toBeNull();

        proxy.accept();
        await expect.poll(() => publishedAt(eventId), { timeout: 15_000 }).not.toBeNull();
      } finally {
        await fresh.stop();
      }
    });

    it('starts no new add while one that outlived its pass is still pending', async () => {
      await placeThing();
      const fresh = new OutboxRelay(database.db, runner, allHandlers, {
        pollMs: 20,
        addTimeoutMs: 50,
      });
      // Redis connected but not answering these adds: they never settle. The event goes to both
      // queues, so one pass is exactly one add on each (#198 TL4).
      const adds = (['notifications', 'fiscalization'] as const).map((queue) =>
        vi
          .spyOn(runner.queue(queue), 'addBulk')
          .mockImplementation(() => new Promise(() => undefined)),
      );

      fresh.start();
      try {
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(adds.map((add) => add.mock.calls.length)).toEqual([1, 1]);
      } finally {
        await fresh.stop();
      }
    });
  });

  describe('noticing a stuck relay (#183 I5)', () => {
    it('raises the backlog alarm even while a pass hangs', async () => {
      const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const thingId = randomUUID();
      await database.db.insert(outboxEvents).values({
        eventType: 'thing.placed',
        aggregateType: 'thing',
        aggregateId: thingId,
        payload: { thingId },
        createdAt: sql`now() - interval '10 minutes'`,
      });
      const fresh = new OutboxRelay(database.db, runner, allHandlers, { pollMs: 20 });
      // A pass stuck on a dead database connection.
      let release: () => void = () => undefined;
      vi.spyOn(fresh, 'publishBatch').mockImplementation(
        () =>
          new Promise<number>((resolve) => {
            release = () => {
              resolve(0);
            };
          }),
      );

      fresh.start();
      try {
        await expect
          .poll(() =>
            error.mock.calls.some((call) => String(call[1]).includes('not being published')),
          )
          .toBe(true);
        expect(fresh.sinceLastSuccessMs()).toBeUndefined();
      } finally {
        release();
        await fresh.stop();
      }
    });

    it('records when a pass last succeeded, for the readiness check', async () => {
      const fresh = new OutboxRelay(database.db, runner, allHandlers, { pollMs: 20 });
      expect(fresh.sinceLastSuccessMs()).toBeUndefined();
      fresh.start();
      try {
        await expect.poll(() => fresh.sinceLastSuccessMs()).toBeLessThan(5_000);
      } finally {
        await fresh.stop();
      }
    });
  });

  it('deletes only events published more than 7 days ago', async () => {
    const row = (label: string, publishedDaysAgo: number | null, createdDaysAgo = 30) => {
      const thingId = randomUUID();
      return {
        eventType: 'thing.placed',
        aggregateType: 'thing',
        aggregateId: thingId,
        payload: { thingId, label },
        createdAt: new Date(Date.now() - createdDaysAgo * DAY_MS),
        publishedAt:
          publishedDaysAgo === null ? null : new Date(Date.now() - publishedDaysAgo * DAY_MS),
      };
    };
    await database.db
      .insert(outboxEvents)
      .values([row('old', 8), row('recent', 6), row('never published', null)]);

    await new OutboxRetentionJob(outbox).handle();

    const left = await database.db.select({ payload: outboxEvents.payload }).from(outboxEvents);
    expect(left.map((r) => r.payload.label).sort()).toEqual(['never published', 'recent']);
  });

  /** Events published `daysAgo`, straight into the table. */
  async function publishedEvents(count: number, daysAgo: number): Promise<string[]> {
    const at = new Date(Date.now() - daysAgo * DAY_MS);
    const rows = await database.db
      .insert(outboxEvents)
      .values(
        Array.from({ length: count }, () => {
          const thingId = randomUUID();
          return {
            eventType: 'thing.placed',
            aggregateType: 'thing',
            aggregateId: thingId,
            payload: { thingId },
            createdAt: at,
            publishedAt: at,
          };
        }),
      )
      .returning({ id: outboxEvents.id });
    return rows.map((row) => row.id);
  }

  it('deletes more old events than one batch holds (#183 TI6)', async () => {
    await publishedEvents(OUTBOX_RETENTION_BATCH + 5, 8);

    await new OutboxRetentionJob(outbox).handle();

    expect(await database.db.$count(outboxEvents)).toBe(0);
  });

  it('skips old events another run holds, instead of waiting for them (#183 TI6)', async () => {
    const [held] = await publishedEvents(2, 8);

    const deleted = await whileRowsLocked(
      database.db,
      (tx) =>
        tx
          .select()
          .from(outboxEvents)
          .where(eq(outboxEvents.id, held ?? ''))
          .for('update'),
      () => outbox.deletePublishedBefore(new Date(Date.now() - 7 * DAY_MS), 10),
    );

    expect(deleted).toBe(1);
    expect(await database.db.select({ id: outboxEvents.id }).from(outboxEvents)).toEqual([
      { id: held },
    ]);
  });
});

describe('JobRunner names', () => {
  it('refuses a handler name with a colon, which BullMQ rejects in job IDs', () => {
    const handler: JobHandler<Record<string, never>> = {
      queue: 'housekeeping',
      name: 'bad:name',
      schema: z.object({}).strict(),
      handle: () => Promise.resolve(),
    };
    expect(() => new JobRunner([handler], { redisUrl: 'redis://127.0.0.1:1' })).toThrow(
      'Job names cannot contain ":"',
    );
  });
});
