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
  'housekeeping',
] as const;

export type QueueName = (typeof QUEUE_NAMES)[number];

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
 * the first attempt wait 10 s, 20 s, ..., 640 s: about 21 minutes in all. (ADR 0018 says "about
 * 40 minutes"; the attempts and the 10 s start it names are what is configured here.)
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
