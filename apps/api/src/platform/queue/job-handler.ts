import type { z } from 'zod';

import type { QueueName } from './queues.js';

/** What a handler learns about the job it runs. */
export interface JobContext {
  readonly jobId: string;
  /** 1 for the first try, 2 for the first retry, and so on. */
  readonly attempt: number;
}

/**
 * One kind of job, run by the worker (ADR 0018). Each module exports its handlers, and
 * `worker.module.ts` lists them explicitly.
 *
 * A handler must be idempotent: a job can run more than once (retries, a crash after the work
 * but before BullMQ recorded it, two workers during a deploy). Check the current state before
 * acting.
 */
export interface JobHandler<T = unknown> {
  readonly queue: QueueName;
  /** Unique across all handlers, e.g. `sessions.delete_expired`. Also the scheduler's ID. */
  readonly name: string;
  /** Job data is external input: it is validated before `handle` runs. */
  readonly schema: z.ZodType<T>;
  /** Run on a fixed interval, started by the worker. Omit for jobs added by events. */
  readonly schedule?: { readonly everyMs: number };
  // Method syntax on purpose: it lets a JobHandler<{...}> sit in a JobHandler[] list.
  handle(data: T, context: JobContext): Promise<void>;
}
