import type { RedisClient } from '../../redis/redis.module.js';

/** Written by a worker that is well, read by the API's status page. Several workers share it. */
const KEY = 'worker:heartbeat';

/**
 * How long a sign of life counts. Long enough for a release or a restart, so neither wakes anybody
 * up; the worker leaves one every 30 seconds.
 */
export const HEARTBEAT_TTL_S = 3 * 60;

export async function leaveHeartbeat(redis: RedisClient): Promise<void> {
  await redis.set(KEY, new Date().toISOString(), {
    expiration: { type: 'EX', value: HEARTBEAT_TTL_S },
  });
}

export async function hasHeartbeat(redis: RedisClient): Promise<boolean> {
  return (await redis.exists(KEY)) === 1;
}
