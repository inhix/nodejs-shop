import { Logger } from '@nestjs/common';
import { RedisContainer } from '@testcontainers/redis';
import type { StartedRedisContainer } from '@testcontainers/redis';
import { Queue } from 'bullmq';
import { DrizzleQueryError } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type { JobContext, JobHandler } from '../../src/platform/queue/job-handler.js';
import { JobRunner } from '../../src/platform/queue/job-runner.js';
import type { JobRunnerOptions } from '../../src/platform/queue/job-runner.js';
import { createQueueRedisClient, queueConnection } from '../../src/platform/queue/queue-redis.js';
import type * as QueueRedis from '../../src/platform/queue/queue-redis.js';
import { QUEUE_CONCURRENCY, QUEUE_NAMES, QUEUE_PREFIX } from '../../src/platform/queue/queues.js';
import { composeImage } from '../support/images.js';
import { gate } from '../support/locks.js';
import { cuttableProxy } from '../support/tcp-proxy.js';
import type { CuttableProxy } from '../support/tcp-proxy.js';

// Spies that call through, so a test can count the runner's connections (#183 TI6).
vi.mock('../../src/platform/queue/queue-redis.js', async (importOriginal) => {
  const real = await importOriginal<typeof QueueRedis>();
  return {
    ...real,
    createQueueRedisClient: vi.fn(real.createQueueRedisClient),
    queueConnection: vi.fn(real.queueConnection),
  };
});

/** Fast retries for tests that need several attempts; the defaults would take 20 minutes. */
const QUICK_RETRIES = { attempts: 3, backoff: { type: 'fixed', delay: 20 } } as const;

/** A handler on the `housekeeping` queue that records what it ran and may fail on purpose. */
function recordingHandler(
  name: string,
  behaviour: (value: string) => Promise<void> = () => Promise.resolve(),
) {
  const runs: { value: string; attempt: number }[] = [];
  const handler: JobHandler<{ value: string }> = {
    queue: 'housekeeping',
    name,
    schema: z.object({ value: z.string() }).strict(),
    async handle(data, context) {
      runs.push({ value: data.value, attempt: context.attempt });
      await behaviour(data.value);
    },
  };
  return { handler, runs };
}

describe('JobRunner (real Redis)', () => {
  let redis: StartedRedisContainer;
  let url: string;
  const runners: JobRunner[] = [];

  /** A runner that the test's afterEach closes, so a failing test leaves no worker behind. */
  async function startRunner(
    handlers: JobHandler[],
    redisUrl = url,
    options: Partial<JobRunnerOptions> = {},
  ): Promise<JobRunner> {
    const runner = new JobRunner(handlers, { redisUrl, drainDelaySeconds: 1, ...options });
    runners.push(runner);
    await runner.start();
    return runner;
  }

  async function stateOf(runner: JobRunner, jobId: string): Promise<string | undefined> {
    const job = await runner.queue('housekeeping').getJob(jobId);
    return job === undefined ? undefined : job.getState();
  }

  beforeAll(async () => {
    redis = await new RedisContainer(composeImage('redis')).start();
    url = `redis://${redis.getHost()}:${String(redis.getFirstMappedPort())}`;
  });

  afterEach(async () => {
    await Promise.all(runners.splice(0).map((runner) => runner.close()));
    // Each test starts from an empty Redis: jobs and schedules of one test never leak.
    const client = createQueueRedisClient(url);
    await client.connect();
    await client.flushAll();
    await client.close();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await redis.stop();
  });

  it('refuses two handlers with the same name', () => {
    const { handler } = recordingHandler('test.same');
    expect(() => new JobRunner([handler, handler], { redisUrl: url })).toThrow(/test\.same/);
  });

  it('runs a job with validated data, using the ADR 0018 defaults', async () => {
    const { handler, runs } = recordingHandler('test.record');
    const runner = await startRunner([handler]);

    const job = await runner.queue('housekeeping').add('test.record', { value: 'a' });

    await expect.poll(() => stateOf(runner, job.id ?? ''), { timeout: 10_000 }).toBe('completed');
    expect(runs).toEqual([{ value: 'a', attempt: 1 }]);
    expect(job.opts).toMatchObject({
      attempts: 8,
      backoff: { type: 'exponential', delay: 10_000 },
      // Completed jobs kept a day, failed ones 30 days, so failures stay visible (#183 TI6).
      removeOnComplete: { age: 24 * 60 * 60 },
      removeOnFail: { age: 30 * 24 * 60 * 60 },
    });
  });

  it('wraps every Redis client it makes, for queues and workers alike (#183 TI6)', async () => {
    const made = vi.mocked(createQueueRedisClient).mock.results;
    const wrapped = vi.mocked(queueConnection).mock.calls;
    const [madeBefore, wrappedBefore] = [made.length, wrapped.length];

    await startRunner([recordingHandler('test.connections').handler]);

    const clients = made.slice(madeBefore).map((result): unknown => result.value);
    // One per queue, plus the worker's. An unwrapped one would crash the process on an error
    // BullMQ no longer listens for (queue-redis.spec.ts).
    expect(clients.length).toBeGreaterThan(QUEUE_NAMES.length);
    expect(wrapped.slice(wrappedBefore).map(([client]): unknown => client)).toEqual(clients);
  });

  it('retries a failing job, then keeps it as failed and logs an error', async () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { handler, runs } = recordingHandler('test.fails', () =>
      Promise.reject(new Error('provider down')),
    );
    const runner = await startRunner([handler]);

    const job = await runner.queue('housekeeping').add('test.fails', { value: 'b' }, QUICK_RETRIES);

    await expect.poll(() => stateOf(runner, job.id ?? ''), { timeout: 10_000 }).toBe('failed');
    expect(runs.map((run) => run.attempt)).toEqual([1, 2, 3]);
    const failed = await runner.queue('housekeeping').getJob(job.id ?? '');
    expect(failed?.failedReason).toBe('provider down');
    expect(warn).toHaveBeenCalledTimes(2);
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]?.[0]).toMatchObject({ job: 'test.fails', attempt: 3, attempts: 3 });
    // The job's data never reaches the logs: it may hold personal data.
    expect(JSON.stringify([...error.mock.calls, ...warn.mock.calls])).not.toContain('"b"');
  });

  it('reports a job that ran out of retries once, by name and error class only (#295)', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    class ProviderDownError extends Error {
      override name = 'ProviderDownError';
    }
    const { handler } = recordingHandler('test.reported', () =>
      Promise.reject(new ProviderDownError('secret-in-message')),
    );
    const reports: unknown[] = [];
    const runner = await startRunner([handler], url, {
      onFinalFailure: (failure) => {
        reports.push(failure);
        return Promise.resolve();
      },
    });

    const job = await runner
      .queue('housekeeping')
      .add('test.reported', { value: 'personal' }, QUICK_RETRIES);

    await expect.poll(() => reports.length, { timeout: 10_000 }).toBe(1);
    expect(reports[0]).toEqual({
      queue: 'housekeeping',
      jobName: 'test.reported',
      jobId: job.id,
      attempts: 3,
      errorClass: 'ProviderDownError',
    });
    expect(JSON.stringify(reports)).not.toMatch(/personal|secret-in-message/);
  });

  it('keeps the job failed even when reporting it fails', async () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { handler } = recordingHandler('test.unreported', () => Promise.reject(new Error('x')));
    const runner = await startRunner([handler], url, {
      onFinalFailure: () => Promise.reject(new Error('outbox down')),
    });

    const job = await runner
      .queue('housekeeping')
      .add('test.unreported', { value: 'c' }, QUICK_RETRIES);

    await expect.poll(() => stateOf(runner, job.id ?? ''), { timeout: 10_000 }).toBe('failed');
    await expect
      .poll(() =>
        error.mock.calls.some(([, message]) => message === 'Could not report a failed job'),
      )
      .toBe(true);
  });

  it('fails invalid job data at once, without retries or echoing the data', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { handler, runs } = recordingHandler('test.record');
    const runner = await startRunner([handler]);

    const job = await runner
      .queue('housekeeping')
      .add('test.record', { value: 42, email: 'someone@example.com' }, QUICK_RETRIES);

    await expect.poll(() => stateOf(runner, job.id ?? ''), { timeout: 10_000 }).toBe('failed');
    const failed = await runner.queue('housekeeping').getJob(job.id ?? '');
    expect(runs).toEqual([]);
    expect(failed?.attemptsMade).toBe(1);
    expect(failed?.failedReason).toMatch(/^Invalid data for job test\.record: /);
    expect(failed?.failedReason).not.toContain('someone@example.com');
  });

  it('retries a job no handler knows, so a newer worker can take it (#183 I2)', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    // An older worker, without the new job's handler, takes it first and fails it.
    const old = await startRunner([recordingHandler('test.record').handler]);
    const job = await old
      .queue('housekeeping')
      .add(
        'test.added_later',
        { value: 'x' },
        { attempts: 5, backoff: { type: 'fixed', delay: 300 } },
      );
    await expect
      .poll(async () => (await old.queue('housekeeping').getJob(job.id ?? ''))?.attemptsMade, {
        timeout: 10_000,
      })
      .toBe(1);
    await old.close();

    // The deploy finishes: a newer worker, with the handler, runs the retry.
    const { handler, runs } = recordingHandler('test.added_later');
    const newer = await startRunner([handler]);
    await expect.poll(() => stateOf(newer, job.id ?? ''), { timeout: 10_000 }).toBe('completed');
    expect(runs.map((run) => run.value)).toEqual(['x']);
  });

  it('keeps no query values in the failed reason it leaves in Redis (#183 I4)', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { handler } = recordingHandler('test.query', () =>
      Promise.reject(
        new DrizzleQueryError('select * from users where email = $1', ['olena@example.com']),
      ),
    );
    const runner = await startRunner([handler]);

    const job = await runner
      .queue('housekeeping')
      .add('test.query', { value: 'x' }, { attempts: 1 });

    await expect.poll(() => stateOf(runner, job.id ?? ''), { timeout: 10_000 }).toBe('failed');
    const failed = await runner.queue('housekeeping').getJob(job.id ?? '');
    expect(failed?.failedReason).toContain('select * from users where email = $1');
    expect(JSON.stringify([failed?.failedReason, failed?.stacktrace])).not.toContain(
      'olena@example.com',
    );
  });

  it("fires a schedule with the runner's own job options and empty data (#183 I12, TI1)", async () => {
    const { handler, runs } = recordingHandler('test.ticking');
    const ticking = {
      ...handler,
      schema: z.object({}).strict(),
      handle: (_data: unknown, context: { attempt: number }) => {
        runs.push({ value: 'tick', attempt: context.attempt });
        return Promise.resolve();
      },
      schedule: { everyMs: 200 },
    };
    const runner = new JobRunner([ticking], {
      redisUrl: url,
      drainDelaySeconds: 1,
      defaultJobOptions: QUICK_RETRIES,
    });
    runners.push(runner);
    await runner.start();

    await expect.poll(() => runs.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
    const [fired] = await runner.queue('housekeeping').getJobs(['completed']);
    expect(fired?.data).toEqual({});
    expect(fired?.opts.attempts).toBe(QUICK_RETRIES.attempts);
  });

  it('tells a cron job when it was due, on a retry too (#567)', async () => {
    const seen: JobContext[] = [];
    const runner = await startRunner(
      [
        {
          ...recordingHandler('test.clock').handler,
          schema: z.object({}).strict(),
          schedule: { pattern: '* * * * * *', tz: 'Europe/Kyiv' },
          handle: (_data: unknown, context: JobContext) => {
            seen.push(context);
            return context.attempt === 1
              ? Promise.reject(new Error('fails once'))
              : Promise.resolve();
          },
        },
      ],
      url,
      { defaultJobOptions: QUICK_RETRIES },
    );

    await expect.poll(() => seen.some((run) => run.attempt === 2), { timeout: 10_000 }).toBe(true);
    await runner.close();

    const retry = seen.find((run) => run.attempt === 2);
    const first = seen.find((run) => run.jobId === retry?.jobId);
    expect(retry?.dueAt).toEqual(first?.dueAt);
    // On the second, as the pattern says, not when it happened to run.
    expect(retry?.dueAt?.getMilliseconds()).toBe(0);
  });

  it('removes a retired schedule on its periodic check, even one an older worker put back (#200)', async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { handler } = recordingHandler('test.current');
    const runner = await startRunner([{ ...handler, schedule: { everyMs: 3_600_000 } }], url, {
      scheduleCheckMs: 50,
      retiredSchedules: new Set(['test.renamed']),
    });
    // An older worker, still running during the deploy, puts its old schedule back.
    await runner
      .queue('housekeeping')
      .upsertJobScheduler('test.renamed', { every: 60_000 }, { name: 'test.renamed' });

    await expect
      .poll(
        async () =>
          (await runner.queue('housekeeping').getJobSchedulers()).map((s) => s.key).sort(),
        { timeout: 5_000 },
      )
      .toEqual(['test.current']);
  });

  it('registers a schedule once, however many workers start, and removes stale ones', async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    // A schedule left behind by a job that was renamed or deleted.
    const leftover = new Queue('housekeeping', {
      connection: queueConnection(createQueueRedisClient(url)),
      prefix: QUEUE_PREFIX,
    });
    await leftover.upsertJobScheduler(
      'test.old_name',
      { every: 60_000 },
      { name: 'test.old_name' },
    );
    await leftover.close();
    const { handler } = recordingHandler('test.scheduled');
    const scheduled = { ...handler, schedule: { everyMs: 3_600_000 } };

    const [first] = await Promise.all([startRunner([scheduled]), startRunner([scheduled])]);

    const schedulers = await first.queue('housekeeping').getJobSchedulers();
    expect(schedulers.map(({ key, every }) => ({ key, every }))).toEqual([
      { key: 'test.scheduled', every: 3_600_000 },
    ]);
  });

  it('registers a cron schedule in its time zone (#241)', async () => {
    const { handler } = recordingHandler('test.nightly');
    const nightly = { ...handler, schedule: { pattern: '0 3 * * *', tz: 'Europe/Kyiv' } };
    const runner = await startRunner([nightly]);

    const schedulers = await runner.queue('housekeeping').getJobSchedulers();
    expect(schedulers.map(({ key, pattern, tz, every }) => ({ key, pattern, tz, every }))).toEqual([
      { key: 'test.nightly', pattern: '0 3 * * *', tz: 'Europe/Kyiv', every: undefined },
    ]);
    // The next run is 03:00 in Kyiv, whatever the server's own time zone.
    const [next] = await runner.queue('housekeeping').getDelayed();
    const kyivHour = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Kyiv',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date((next?.timestamp ?? 0) + (next?.opts.delay ?? 0)));
    expect(kyivHour).toBe('03:00');
  });

  describe('starting again with a schedule already in Redis (#581)', () => {
    const DAILY = { pattern: '0 6 * * *', tz: 'Europe/Kyiv' };

    /** The runs waiting for their time, with the options they will have. */
    const planned = async (runner: JobRunner) =>
      (await runner.queue('housekeeping').getDelayed()).map((job) => ({
        id: job.id,
        attempts: job.opts.attempts,
      }));

    it('keeps a run that is overdue, so it is late and not lost', async () => {
      const seen: JobContext[] = [];
      const clock: JobHandler = {
        ...recordingHandler('test.overdue').handler,
        schema: z.object({}).strict(),
        schedule: { pattern: '*/2 * * * * *', tz: 'Europe/Kyiv' },
        handle: (_data: unknown, context: JobContext) => {
          seen.push(context);
          return Promise.resolve();
        },
      };
      const freed = gate();
      const busy: JobHandler = {
        ...recordingHandler('test.busy').handler,
        schema: z.object({}).strict(),
        handle: () => freed.opened,
      };
      // Down when the run falls due, and busy when back: the run is still waiting at the sync.
      const before = await startRunner([clock]);
      await before.close();
      seen.length = 0;
      const client = createQueueRedisClient(url);
      const queue = new Queue('housekeeping', {
        connection: queueConnection(client),
        prefix: QUEUE_PREFIX,
      });
      for (let slot = 0; slot < QUEUE_CONCURRENCY.housekeeping; slot += 1) {
        await queue.add('test.busy', {});
      }
      const next = (await queue.getJobSchedulers())[0]?.next ?? 0;
      await expect.poll(() => Date.now(), { timeout: 5_000 }).toBeGreaterThan(next);

      await startRunner([clock, busy]);
      freed.open();

      await expect.poll(() => seen[0]?.dueAt?.getTime(), { timeout: 10_000 }).toBe(next);
      await queue.close();
    });

    it('takes over a changed time, time zone or number of attempts', async () => {
      const { handler } = recordingHandler('test.daily');
      let last = '';
      for (const change of [
        { schedule: DAILY },
        { schedule: { ...DAILY, pattern: '0 7 * * *' } },
        { schedule: { ...DAILY, tz: 'Asia/Tokyo' } },
      ]) {
        const runner = await startRunner([{ ...handler, ...change }]);
        const runs = await planned(runner);
        expect(runs).toEqual([{ id: expect.any(String) as string, attempts: 8 }]);
        expect(runs[0]?.id).not.toBe(last);
        last = runs[0]?.id ?? '';
        await runner.close();
      }
      const runner = await startRunner([
        { ...handler, schedule: { ...DAILY, tz: 'Asia/Tokyo' }, attempts: 3 },
      ]);
      expect(await planned(runner)).toEqual([{ id: last, attempts: 3 }]);
    });

    it('plans a run again when the schedule is there but its run is gone', async () => {
      const daily = { ...recordingHandler('test.daily').handler, schedule: DAILY };
      const before = await startRunner([daily]);
      const [run] = await planned(before);
      await before.close();
      const client = createQueueRedisClient(url);
      await client.connect();
      await client.zRem(`${QUEUE_PREFIX}:housekeeping:delayed`, run?.id ?? '');
      await client.del(`${QUEUE_PREFIX}:housekeeping:${run?.id ?? ''}`);
      await client.close();

      const after = await startRunner([daily]);

      expect(await planned(after)).toEqual([run]);
    });
  });

  it('puts back schedules Redis lost while running, and reports them missing until then (#183 I1)', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { handler } = recordingHandler('test.scheduled');
    const scheduled = { ...handler, schedule: { everyMs: 3_600_000 } };
    const runner = await startRunner([scheduled], url, { scheduleCheckMs: 100 });
    expect(await runner.missingSchedules()).toEqual([]);
    // Hold the keeper's restore until the test has seen the schedule missing, whatever the load.
    let restore: () => void = () => undefined;
    const restoring = new Promise<void>((resolve) => {
      restore = resolve;
    });
    const queue = runner.queue('housekeeping');
    const upsert = queue.upsertJobScheduler.bind(queue);
    vi.spyOn(queue, 'upsertJobScheduler').mockImplementation(async (...args) => {
      await restoring;
      return upsert(...args);
    });

    // A Redis restart without persistence, a failover to an empty node, or a flush.
    const client = createQueueRedisClient(url);
    await client.connect();
    await client.flushAll();
    await client.close();
    expect(await runner.missingSchedules()).toEqual(['test.scheduled']);

    restore();
    await expect.poll(() => runner.missingSchedules(), { timeout: 5_000 }).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      { queue: 'housekeeping', scheduler: 'test.scheduled' },
      'Restored a lost schedule',
    );
  });

  it('leaves schedules already in place alone on its periodic check', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { handler } = recordingHandler('test.scheduled');
    const scheduled = { ...handler, schedule: { everyMs: 3_600_000 } };
    const runner = await startRunner([scheduled], url, { scheduleCheckMs: 100 });
    const queue = runner.queue('housekeeping');
    const read = vi.spyOn(queue, 'getJobSchedulers');
    const upsert = vi.spyOn(queue, 'upsertJobScheduler');

    // The check really ran (it reads the schedules) and changed nothing (#198 TL4).
    await expect.poll(() => read.mock.calls.length, { timeout: 5_000 }).toBeGreaterThanOrEqual(2);
    expect(upsert).not.toHaveBeenCalled();
  });

  it('never removes a schedule another version declares, during a rolling deploy (#198 L1)', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const old = recordingHandler('test.old_version').handler;
    const added = recordingHandler('test.new_version').handler;
    const every = { schedule: { everyMs: 3_600_000 } };
    const oldWorker = await startRunner([{ ...old, ...every }], url, { scheduleCheckMs: 50 });
    await startRunner(
      [
        { ...old, ...every },
        { ...added, ...every },
      ],
      url,
      { scheduleCheckMs: 50 },
    );

    const keys = async () =>
      (await oldWorker.queue('housekeeping').getJobSchedulers()).map((s) => s.key).sort();
    // Several of the old worker's checks run meanwhile; the new schedule must survive them all.
    for (let i = 0; i < 10; i += 1) {
      expect(await keys()).toEqual(['test.new_version', 'test.old_version']);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  });

  it(
    'retries a failed restore after scheduleRetryMs, not a whole check interval (#198 L6)',
    { timeout: 30_000 },
    async () => {
      vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const { handler } = recordingHandler('test.scheduled');
      const scheduled = { ...handler, schedule: { everyMs: 3_600_000 } };
      // A wide gap between the two delays, so a loaded machine cannot blur them.
      const runner = await startRunner([scheduled], url, {
        scheduleCheckMs: 6_000,
        scheduleRetryMs: 50,
      });
      const queue = runner.queue('housekeeping');
      const upsert = queue.upsertJobScheduler.bind(queue);
      const attempts: number[] = [];
      vi.spyOn(queue, 'upsertJobScheduler').mockImplementation(async (...args) => {
        attempts.push(Date.now());
        if (attempts.length === 1) throw new Error('Redis hiccup');
        return upsert(...args);
      });
      const client = createQueueRedisClient(url);
      await client.connect();
      await client.flushAll();
      await client.close();

      await expect.poll(() => runner.missingSchedules(), { timeout: 20_000 }).toEqual([]);
      expect(attempts).toHaveLength(2);
      // Far under the 6 s check interval, even on a loaded machine.
      expect((attempts[1] ?? 0) - (attempts[0] ?? 0)).toBeLessThan(4_000);
    },
  );

  it('lets a running job finish before close() resolves', async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { handler, runs } = recordingHandler('test.slow', () => gate);
    const runner = await startRunner([handler]);
    const job = await runner.queue('housekeeping').add('test.slow', { value: 'c' });
    await expect.poll(() => runs.length, { timeout: 10_000 }).toBe(1);
    // Read through a separate queue: the runner's own connections close below.
    const observer = new Queue('housekeeping', {
      connection: queueConnection(createQueueRedisClient(url)),
      prefix: QUEUE_PREFIX,
    });

    let closed = false;
    const closing = runner.close().then(() => {
      closed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(closed).toBe(false);

    release();
    await closing;
    expect(await (await observer.getJob(job.id ?? ''))?.getState()).toBe('completed');
    await observer.close();
  });

  describe('when every Redis connection is cut', () => {
    let proxy: CuttableProxy;
    let proxied: string;

    beforeAll(async () => {
      proxy = cuttableProxy({ host: redis.getHost(), port: redis.getFirstMappedPort() });
      proxied = `redis://127.0.0.1:${String(await proxy.listen())}`;
    });

    afterAll(async () => {
      await proxy.close();
    });

    it('answers at once, sending nothing, when asked for missing schedules while Redis is down (#198 L7)', async () => {
      vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const { handler } = recordingHandler('test.scheduled');
      const runner = await startRunner([{ ...handler, schedule: { everyMs: 3_600_000 } }], proxied);
      proxy.refuse();
      try {
        await expect.poll(() => runner.queuesReady(), { timeout: 5_000 }).toBe(false);
        const read = vi.spyOn(runner.queue('housekeeping'), 'getJobSchedulers');

        await expect(runner.missingSchedules()).rejects.toThrow('not connected');
        expect(read).not.toHaveBeenCalled();
      } finally {
        proxy.accept();
      }
    });

    it('starts while Redis is down, says so, and sets up its schedules once Redis is back (#183 I6)', async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const { handler } = recordingHandler('test.scheduled');
      const scheduled = { ...handler, schedule: { everyMs: 3_600_000 } };
      proxy.refuse();
      try {
        // Returns instead of waiting for Redis forever.
        const runner = await startRunner([scheduled], proxied, {
          firstSyncTimeoutMs: 200,
          scheduleRetryMs: 100,
        });
        expect(warn.mock.calls.map((call) => String(call[1]))).toContainEqual(
          expect.stringContaining('the schedules are set up once it does'),
        );

        proxy.accept();
        await expect
          .poll(() => runner.missingSchedules().catch(() => ['unknown']), { timeout: 15_000 })
          .toEqual([]);
      } finally {
        proxy.accept();
      }
    });

    it('reconnects and keeps running jobs', async () => {
      vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const { handler, runs } = recordingHandler('test.record');
      const runner = await startRunner([handler], proxied);
      const first = await runner.queue('housekeeping').add('test.record', { value: 'before' });
      await expect
        .poll(() => stateOf(runner, first.id ?? ''), { timeout: 10_000 })
        .toBe('completed');

      proxy.cutAll();

      // Adding may fail while the producer reconnects; retry the add, as the relay will.
      await expect
        .poll(
          () =>
            runner
              .queue('housekeeping')
              .add('test.record', { value: 'after' })
              .then(() => true)
              .catch(() => false),
          { timeout: 15_000 },
        )
        .toBe(true);
      await expect
        .poll(() => runs.map((run) => run.value), { timeout: 15_000 })
        .toEqual(['before', 'after']);
    });
  });
});
