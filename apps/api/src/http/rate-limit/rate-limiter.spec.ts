import { describe, expect, it } from 'vitest';

import type { RedisClient } from '../../redis/redis.module.js';
import { MemoryWindowCounter } from './memory-counter.js';
import type { RateLimitPolicy } from './policies.js';
import { RateLimiter } from './rate-limiter.js';

/** A Redis that is down: every command fails at once. */
const redisDown = {
  eval: () => Promise.reject(new Error('The client is closed')),
  del: () => Promise.reject(new Error('The client is closed')),
} as unknown as RedisClient;

const loginLike: RateLimitPolicy = {
  scope: 'test-login',
  limit: 3,
  windowMs: 60_000,
  whenRedisIsDown: 'count-in-memory',
};

/** A limiter whose in-memory fallback holds only `size` windows. */
function limiterWithRoomFor(size: number): RateLimiter {
  const limiter = new RateLimiter(redisDown);
  // The fallback is private; a small one shows what happens when it is full.
  Object.assign(limiter, { memory: new MemoryWindowCounter(size) });
  return limiter;
}

describe('RateLimiter while Redis is down', () => {
  it('counts sign-in-like limits in memory', async () => {
    const limiter = limiterWithRoomFor(10);
    for (let attempt = 0; attempt < loginLike.limit; attempt += 1) {
      await limiter.consume(loginLike, 'victim');
    }
    await expect(limiter.consume(loginLike, 'victim')).rejects.toMatchObject({
      code: 'rate_limited',
    });
  });

  it('refuses new clients when memory is full, instead of forgetting a counted one (#98)', async () => {
    const limiter = limiterWithRoomFor(2);
    await limiter.consume(loginLike, 'victim');
    await limiter.consume(loginLike, 'filler');
    // Full: an attacker's new key cannot push the victim's window out...
    await expect(limiter.consume(loginLike, 'attacker-1')).rejects.toMatchObject({
      code: 'rate_limited',
    });
    // ...so the victim's window keeps counting where it was.
    await limiter.consume(loginLike, 'victim');
    await limiter.consume(loginLike, 'victim');
    await expect(limiter.consume(loginLike, 'victim')).rejects.toMatchObject({
      code: 'rate_limited',
    });
  });

  it('lets other limits through without counting anything', async () => {
    const limiter = limiterWithRoomFor(1);
    const open: RateLimitPolicy = { ...loginLike, whenRedisIsDown: 'allow' };
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await limiter.consume(open, `client-${String(attempt)}`);
    }
  });
});
