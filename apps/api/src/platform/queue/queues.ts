import type { DefaultJobOptions } from 'bullmq';

/**
 * One queue per consuming module (ADR 0018), so a failing provider only fills its own queue:
 * a Checkbox outage never delays order emails.
 */
export const QUEUE_NAMES = [
  'notifications',
  'fiscalization',
  'payments',
  'orders',
  'inventory',
  'shipping',
  'catalog',
  'feedback',
  'housekeeping',
] as const;

export type QueueName = (typeof QUEUE_NAMES)[number];

/**
 * How many jobs each worker process runs at once per queue (ADR 0018). Every queue is listed, so
 * a new one has to choose. BullMQ gives a job to one worker at a time, so a higher value only
 * runs different jobs side by side; raise it only where those jobs cannot get in each other's way.
 */
export const QUEUE_CONCURRENCY = {
  // Each job sends one email under its own dedup key (`{eventId}.{template}`, unique in
  // `email_messages`), so parallel jobs never share a row; SES throttling is retried (ADR 0023).
  notifications: 5,
  // Checkbox blocks a register for 5 s above 2 receipts a second, and the lock on
  // `lock:checkbox-shift` covers only opening and closing the shift, not the receipts (ADR 0021).
  fiscalization: 1,
  // Refunds are not yet safe to run side by side; keep one at a time until that is fixed.
  payments: 1,
  // Scheduled catch-up jobs that move orders through the state machine: nothing to gain.
  orders: 1,
  // One scheduled check; nothing to run beside it.
  inventory: 1,
  // Nova Poshta rate-limits its API (ADR 0020); bulk waybills and tracking stay sequential.
  shipping: 1,
  // Tells the storefront what staff or orders changed (#643): someone is about to look, and repeating or
  // reordering these messages is harmless.
  catalog: 5,
  // Drawing a customer's photo anew takes much memory (ADR 0060): one at a time.
  feedback: 1,
  // Infrequent scheduled cleanups; nothing to gain.
  housekeeping: 1,
} as const satisfies Readonly<Record<QueueName, number>>;

/** BullMQ's key prefix: keys look like `bull:<queue>:<id>`, matching `<domain>:<id>` (CLAUDE.md). */
export const QUEUE_PREFIX = 'bull';

const SECOND_MS = 1_000;
const DAY_S = 24 * 60 * 60;

/** The first retry waits this long; each later one twice as long as the one before. */
export const RETRY_BASE_DELAY_MS = 10 * SECOND_MS;
export const MAX_ATTEMPTS = 8;

/**
 * ADR 0018 defaults for every job; a job type may override them.
 *
 * Retries: BullMQ's exponential backoff waits `delay * 2^(retry - 1)`, so the 7 retries after
 * the first attempt wait 10 s, 20 s, ..., 640 s: about 21 minutes in all (ADR 0018).
 *
 * Kept for inspection: completed jobs for a day, failed jobs for 30 days, so failures stay
 * visible until someone looks (CLAUDE.md).
 */
export const DEFAULT_JOB_OPTIONS = {
  attempts: MAX_ATTEMPTS,
  backoff: { type: 'exponential', delay: RETRY_BASE_DELAY_MS },
  removeOnComplete: { age: DAY_S },
  removeOnFail: { age: 30 * DAY_S },
} as const satisfies DefaultJobOptions;
