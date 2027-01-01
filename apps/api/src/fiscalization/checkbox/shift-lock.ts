import { randomUUID } from 'node:crypto';

import { withinDeadline } from '../../http/rate-limit/rate-limiter.js';
import type { RedisClient } from '../../redis/redis.module.js';

const KEY = 'lock:checkbox-shift';

/**
 * How long the lock outlives a holder that stops renewing it (a crashed worker). The holder
 * renews it every third of this while it works, because the work can take minutes: opening or
 * closing a shift polls Checkbox for about 30 s, and each call may wait 30 s for an answer.
 */
const TTL_MS = 30_000;

/** Deletes the lock only if it is still ours: it may have expired and been taken by another. */
const RELEASE_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

/** Extends the lock only if it is still ours; 0 when it is not (lost). */
const RENEW_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('PEXPIRE', KEYS[1], ARGV[2])
end
return 0
`;

export interface ShiftLockOptions {
  /** How long to wait for a lock another holds. */
  readonly waitMs?: number;
  readonly pollMs?: number;
  /** Tests shorten it to see renewal at work. */
  readonly ttlMs?: number;
}

/**
 * Stops two workers opening two shifts at once (ADR 0021). Waits for a lock another holds. If
 * Redis is down or does not answer in time (#427 O6), runs without it: the fiscalization queue
 * processes one job at a time per worker, so only a deploy's overlap could race, and Checkbox
 * refuses a second open shift.
 *
 * The holder renews the lock while `work` runs, so it never expires under a live holder however
 * long Checkbox takes; a crashed holder's lock expires within the TTL.
 */
export async function withShiftLock<T>(
  redis: RedisClient,
  work: () => Promise<T>,
  options: ShiftLockOptions = {},
): Promise<T> {
  const owner = randomUUID();
  const ttlMs = options.ttlMs ?? TTL_MS;
  const deadline = Date.now() + (options.waitMs ?? 30_000);
  for (;;) {
    let held: boolean;
    try {
      held =
        (await withinDeadline(
          redis.set(KEY, owner, { condition: 'NX', expiration: { type: 'PX', value: ttlMs } }),
        )) === 'OK';
    } catch {
      // Without the lock; a Redis that was only slow may have granted it, so it is freed below.
      break;
    }
    if (held) break;
    if (Date.now() > deadline) throw new Error('The Checkbox shift lock is held too long');
    await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? 500));
  }
  const renewal = setInterval(() => {
    // A failed renewal (Redis down for a moment) is retried at the next tick; if the lock was
    // lost meanwhile, Checkbox still refuses a second open shift.
    redis
      .eval(RENEW_SCRIPT, { keys: [KEY], arguments: [owner, String(ttlMs)] })
      .catch(() => undefined);
  }, ttlMs / 3);
  try {
    return await work();
  } finally {
    clearInterval(renewal);
    try {
      await withinDeadline(redis.eval(RELEASE_SCRIPT, { keys: [KEY], arguments: [owner] }));
    } catch {
      // It expires on its own.
    }
  }
}
