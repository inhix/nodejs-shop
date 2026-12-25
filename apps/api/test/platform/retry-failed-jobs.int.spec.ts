import { Logger } from '@nestjs/common';
import { RedisContainer } from '@testcontainers/redis';
import type { StartedRedisContainer } from '@testcontainers/redis';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type { JobHandler } from '../../src/platform/queue/job-handler.js';
import { JobRunner } from '../../src/platform/queue/job-runner.js';
import { createQueueRedisClient } from '../../src/platform/queue/queue-redis.js';
import { retryFailedJobs } from '../../src/platform/queue/retry-failed-jobs.js';
import { composeImage } from '../support/images.js';

describe('retry-failed-jobs (real Redis, #433 R3)', () => {
  let redis: StartedRedisContainer;
  let url: string;
  let runner: JobRunner;
  /** While true, the made-up provider refuses every job. */
  let down: boolean;
  const done: string[] = [];

  const handler = (name: string, queue: JobHandler['queue']): JobHandler<{ value: string }> => ({
    queue,
    name,
    schema: z.object({ value: z.string() }).strict(),
    handle: (data, { attempt }) => {
      if (down) return Promise.reject(new Error('The provider is down'));
      done.push(`${name} ${data.value} attempt ${String(attempt)}`);
      return Promise.resolve();
    },
  });

  /** Runs the command and answers its exit code and what it printed. */
  async function run(...argv: string[]) {
    const out: string[] = [];
    const errors: string[] = [];
    const io = {
      out: (line: string) => out.push(line),
      error: (line: string) => errors.push(line),
    };
    const code = await retryFailedJobs(argv, io, url);
    return { code, out: out.join('\n'), errors: errors.join('\n') };
  }

  const failedCount = async () =>
    (await runner.queue('payments').getFailedCount()) +
    (await runner.queue('shipping').getFailedCount());

  beforeAll(async () => {
    redis = await new RedisContainer(composeImage('redis')).start();
    url = `redis://${redis.getHost()}:${String(redis.getFirstMappedPort())}`;
  });

  beforeEach(async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    down = true;
    done.length = 0;
    runner = new JobRunner(
      [handler('payments.refund', 'payments'), handler('shipping.create_waybill', 'shipping')],
      {
        redisUrl: url,
        drainDelaySeconds: 1,
        defaultJobOptions: { attempts: 2, backoff: { type: 'fixed', delay: 10 } },
      },
    );
    await runner.start();
    const add = (queue: 'payments' | 'shipping', name: string, id: string) =>
      runner.queue(queue).add(name, { value: `phone-of-${id}` }, { jobId: id });
    await add('payments', 'payments.refund', 'refund-1');
    await add('shipping', 'shipping.create_waybill', 'waybill-1');
    await add('shipping', 'shipping.create_waybill', 'waybill-2');
    await vi.waitFor(async () => {
      expect(await failedCount()).toBe(3);
    }, 10_000);
  });

  afterEach(async () => {
    await runner.close();
    const client = createQueueRedisClient(url);
    await client.connect();
    await client.flushAll();
    await client.close();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await redis.stop();
  });

  it('only lists without options, never with the data', async () => {
    down = false;
    const { code, out } = await run();
    expect(code).toBe(0);
    expect(out).toContain('payments.refund  refund-1');
    expect(out).toContain('shipping.create_waybill  waybill-2');
    expect(out).toContain('The provider is down');
    expect(out).toContain('3 failed');
    expect(out).not.toContain('phone-of');
    expect(await failedCount()).toBe(3);
    expect(done).toEqual([]);
  });

  it('runs one job again, with its attempts from the start', async () => {
    down = false;
    expect(await run('--id', 'waybill-1')).toMatchObject({
      code: 0,
      out: 'Runs again: shipping.create_waybill waybill-1',
    });
    await vi.waitFor(() => {
      expect(done).toEqual(['shipping.create_waybill phone-of-waybill-1 attempt 1']);
    }, 10_000);
    expect(await failedCount()).toBe(2);
  });

  it('runs every job of one kind again, and no other', async () => {
    down = false;
    expect(await run('--name', 'shipping.create_waybill')).toMatchObject({ code: 0 });
    await vi.waitFor(() => {
      expect(done).toHaveLength(2);
    }, 10_000);
    expect(done.join()).not.toContain('payments.refund');
    expect(await failedCount()).toBe(1);
  });

  it('says what it did not find, and still runs the others', async () => {
    down = false;
    expect(await run('--id', 'waybill-1', '--id', 'nope')).toMatchObject({
      code: 1,
      errors: 'No failed job has the ID nope.',
    });
    await vi.waitFor(() => {
      expect(done).toHaveLength(1);
    }, 10_000);
    expect(await run('--name', 'payments.nope')).toMatchObject({ code: 1, out: '' });
  });

  it.each([[['--id', 'waybill-1', '--name', 'payments.refund']], [['--all']]])(
    'refuses %j as wrong usage and changes nothing',
    async (argv) => {
      expect((await run(...argv)).code).toBe(2);
      expect(await failedCount()).toBe(3);
    },
  );
});
