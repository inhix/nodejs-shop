import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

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

  it('logs which limit was reached, once per window and never for whom (#588)', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const limiter = limiterWithRoomFor(10);
    for (let attempt = 0; attempt < loginLike.limit; attempt += 1) {
      await limiter.consume(loginLike, 'victim');
    }
    expect(log).not.toHaveBeenCalled();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await expect(limiter.consume(loginLike, 'victim')).rejects.toThrow();
    }
    expect(log.mock.calls).toEqual([[{ limit: 'test-login' }, 'Rate limit reached']]);
    log.mockRestore();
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

/** A Redis that counts like the limiter's scripts until `down` is set, then fails at once. */
function flakyRedis() {
  const counts = new Map<string, number>();
  const state = { down: false };
  const redis = {
    eval: (script: string, { keys }: { keys: string[] }) => {
      if (state.down) return Promise.reject(new Error('Redis did not answer in time'));
      const key = keys[0] ?? '';
      const current = counts.get(key) ?? 0;
      if (script.includes('INCR')) {
        counts.set(key, current + 1);
        return Promise.resolve([current + 1, 60_000]);
      }
      counts.set(key, Math.max(0, current - 1));
      return Promise.resolve(Math.max(0, current - 1));
    },
  } as unknown as RedisClient;
  return { redis, state };
}

describe('RateLimiter when Redis stops answering mid-window (#120, E2)', () => {
  it('still refuses the attempt over the limit, counting on from what Redis said', async () => {
    const { redis, state } = flakyRedis();
    const limiter = new RateLimiter(redis);
    for (let attempt = 0; attempt < loginLike.limit; attempt += 1) {
      await limiter.consume(loginLike, 'victim');
    }
    // One late answer, on exactly the attempt that must be refused.
    state.down = true;
    await expect(limiter.consume(loginLike, 'victim')).rejects.toMatchObject({
      code: 'rate_limited',
    });
  });

  it('gives back a released attempt in memory too', async () => {
    const { redis, state } = flakyRedis();
    const limiter = new RateLimiter(redis);
    for (let attempt = 0; attempt < loginLike.limit; attempt += 1) {
      await limiter.consume(loginLike, 'victim');
    }
    await limiter.release(loginLike, 'victim');
    state.down = true;
    await limiter.consume(loginLike, 'victim');
    await expect(limiter.consume(loginLike, 'victim')).rejects.toMatchObject({
      code: 'rate_limited',
    });
  });

  it('lets limits that need no memory through, as before', async () => {
    const { redis, state } = flakyRedis();
    const limiter = new RateLimiter(redis);
    const open: RateLimitPolicy = { ...loginLike, whenRedisIsDown: 'allow' };
    for (let attempt = 0; attempt < open.limit; attempt += 1) {
      await limiter.consume(open, 'client');
    }
    state.down = true;
    await limiter.consume(open, 'client');
  });
});
