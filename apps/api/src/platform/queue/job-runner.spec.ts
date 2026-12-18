import { UnrecoverableError } from 'bullmq';
import type * as BullMQ from 'bullmq';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type { JobHandler } from './job-handler.js';
import { isFinalFailure, JobRunner } from './job-runner.js';
import { QUEUE_CONCURRENCY } from './queues.js';
import type { QueueName } from './queues.js';

/** The options each Worker was built with, by queue name. */
const workerOptions = vi.hoisted(() => new Map<string, { concurrency?: number }>());

// Queues and workers that never touch Redis; the rest of BullMQ (e.g. UnrecoverableError) is real.
vi.mock('bullmq', async (importOriginal) => {
  const real = await importOriginal<typeof BullMQ>();
  class FakeQueue {
    on(): this {
      return this;
    }
    getJobSchedulers(): Promise<[]> {
      return Promise.resolve([]);
    }
    close(): Promise<void> {
      return Promise.resolve();
    }
  }
  class FakeWorker {
    constructor(name: string, _processor: unknown, options: { concurrency?: number }) {
      workerOptions.set(name, options);
    }
    on(): this {
      return this;
    }
    isRunning(): boolean {
      return true;
    }
    close(): Promise<void> {
      return Promise.resolve();
    }
  }
  return { ...real, Queue: FakeQueue, Worker: FakeWorker };
});

vi.mock('./queue-redis.js', () => ({
  createQueueRedisClient: () => ({ isReady: true, isOpen: false, destroy: () => undefined }),
  queueConnection: () => ({}),
}));

const job = (attemptsMade: number, finishedOn?: number) => ({
  opts: { attempts: 8 },
  attemptsMade,
  finishedOn,
});

describe('isFinalFailure (#183 I8)', () => {
  it('is final when out of attempts, unrecoverable, or finished by BullMQ', () => {
    expect(isFinalFailure(job(8), new Error('x'))).toBe(true);
    expect(isFinalFailure(job(1), new UnrecoverableError('x'))).toBe(true);
    // Stalled too often: BullMQ fails it for good with attempts to spare.
    expect(
      isFinalFailure(job(1, Date.now()), new Error('job stalled more than allowable limit')),
    ).toBe(true);
  });

  it('is not final while attempts remain and BullMQ will retry', () => {
    expect(isFinalFailure(job(1), new Error('x'))).toBe(false);
  });
});

describe('JobRunner worker concurrency (ADR 0018)', () => {
  const handler = (queue: QueueName): JobHandler => ({
    queue,
    name: `test.${queue}`,
    schema: z.unknown(),
    handle: () => Promise.resolve(),
  });

  it("gives each queue's worker the concurrency declared for that queue", async () => {
    workerOptions.clear();
    const runner = new JobRunner([handler('notifications'), handler('payments')], {
      redisUrl: 'redis://unused',
    });
    await runner.start();
    await runner.close();

    expect(workerOptions.get('notifications')?.concurrency).toBe(QUEUE_CONCURRENCY.notifications);
    expect(workerOptions.get('payments')?.concurrency).toBe(QUEUE_CONCURRENCY.payments);
    // Only queues with handlers get a worker.
    expect([...workerOptions.keys()].sort()).toEqual(['notifications', 'payments']);
  });

  it('keeps payments, fiscalization and shipping at one job at a time', () => {
    expect(QUEUE_CONCURRENCY.payments).toBe(1);
    expect(QUEUE_CONCURRENCY.fiscalization).toBe(1);
    expect(QUEUE_CONCURRENCY.shipping).toBe(1);
  });
});
