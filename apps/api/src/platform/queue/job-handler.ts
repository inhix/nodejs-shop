import type { z } from 'zod';

import type { AnyOutboxEvent } from '../outbox/outbox-event.js';
import type { QueueName } from './queues.js';

/** When a scheduled job runs: every `everyMs`, or at the times a cron `pattern` names in `tz`. */
export type JobSchedule =
  { readonly everyMs: number } | { readonly pattern: string; readonly tz: string };

/** What a handler learns about the job it runs. */
export interface JobContext {
  readonly jobId: string;
  /** 1 for the first try, 2 for the first retry, and so on. */
  readonly attempt: number;
  /**
   * When a job with a cron `pattern` was due. A late run or a retry keeps it, so work about a
   * certain day asks this, not the clock. Undefined for every other job.
   */
  readonly dueAt?: Date;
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
  /**
   * Run on a schedule, started by the worker: a fixed interval, or a cron pattern in a time zone
   * for work tied to the clock (e.g. `0 3 * * *` in `Europe/Kyiv`). Omit for jobs added by events.
   */
  readonly schedule?: JobSchedule;
  /**
   * The outbox event this handler consumes. The relay adds one job per consumer for each such
   * event, with job ID `{eventId}.{name}`. Use `envelopeSchema(event)` as `schema`.
   */
  readonly consumes?: AnyOutboxEvent;
  /**
   * Attempts for this handler's jobs, scheduled or consumed, instead of the default (ADR 0018
   * allows another count where the work needs it, e.g. fiscal receipts, ADR 0021). Backoff stays
   * exponential.
   */
  readonly attempts?: number;
  // Method syntax on purpose: it lets a JobHandler<{...}> sit in a JobHandler[] list.
  handle(data: T, context: JobContext): Promise<void>;
}
