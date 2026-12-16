import { randomUUID } from 'node:crypto';

import type { RedisClient } from '../../redis/redis.module.js';

const KEY = 'lock:checkbox-shift';
/** Longer than opening a shift takes (a few seconds), short enough to recover from a crash. */
const TTL_MS = 60_000;

/**
 * Stops two workers opening two shifts at once (ADR 0021). Waits for a lock another holds. If
 * Redis is down, runs without it: the fiscalization queue processes one job at a time per
 * worker, so only a deploy's overlap could race, and Checkbox refuses a second open shift.
 */
export async function withShiftLock<T>(
  redis: RedisClient,
  work: () => Promise<T>,
  options: { waitMs?: number; pollMs?: number } = {},
): Promise<T> {
  const owner = randomUUID();
  const deadline = Date.now() + (options.waitMs ?? 30_000);
  for (;;) {
    let held: boolean;
    try {
      held = (await redis.set(KEY, owner, { NX: true, PX: TTL_MS })) === 'OK';
    } catch {
      return work();
    }
    if (held) break;
    if (Date.now() > deadline) throw new Error('The Checkbox shift lock is held too long');
    await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? 500));
  }
  try {
    return await work();
  } finally {
    try {
      // Release only our own lock: it may have expired and been taken by another worker.
      if ((await redis.get(KEY)) === owner) await redis.del(KEY);
    } catch {
      // It expires on its own.
    }
  }
}
