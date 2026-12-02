import { createHash } from 'node:crypto';

import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';

import { REDIS_CLIENT } from '../../redis/redis.module.js';
import type { RedisClient } from '../../redis/redis.module.js';
import { ProblemException } from '../problem-details.filter.js';
import { MemoryWindowCounter } from './memory-counter.js';
import type { WindowCount } from './memory-counter.js';
import type { RateLimitPolicy } from './policies.js';

/**
 * Adds one hit to a fixed window, atomically: the first hit sets the TTL, and a key that has
 * somehow lost its TTL gets one again, so no counter lives forever. Returns {count, ms left}.
 */
const INCREMENT_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {count, ttl}
`;

/** The current window without counting: {count, ms left}, or {0, 0} when there is none. */
const READ_SCRIPT = `
local count = tonumber(redis.call('GET', KEYS[1]) or '0')
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then ttl = 0 end
return {count, ttl}
`;

const scriptResultSchema = z.tuple([z.number().int().min(0), z.number().int().min(0)]);

/** Warn at most this often while Redis is down, so an outage does not flood the logs. */
const OUTAGE_WARNING_INTERVAL_MS = 60_000;

/**
 * The key for "this email from this IP". Hashed, so Redis holds no email addresses.
 */
export function loginAccountKey(email: string, ip: string): string {
  return createHash('sha256').update(`${email}|${ip}`).digest('hex').slice(0, 32);
}

/** 429 `rate_limited` with `Retry-After` in whole seconds (ADR 0014). */
export function rateLimited(remainingMs: number): ProblemException {
  return new ProblemException(HttpStatus.TOO_MANY_REQUESTS, {
    code: 'rate_limited',
    detail: 'Too many requests. Try again later.',
    headers: { 'retry-after': String(Math.max(1, Math.ceil(remainingMs / 1000))) },
  });
}

/**
 * Fixed-window rate limits in Redis (ADR 0014), shared by every API instance. When Redis is
 * down, a policy either lets everything through (ADR 0006) or counts in this instance's
 * memory (login limits, ADR 0012).
 */
@Injectable()
export class RateLimiter {
  private readonly logger = new Logger(RateLimiter.name);
  private readonly memory = new MemoryWindowCounter();
  private lastOutageWarning = 0;

  constructor(@Inject(REDIS_CLIENT) private readonly redis: RedisClient) {}

  /** Counts this request, and refuses it once the limit is exceeded. */
  async consume(policy: RateLimitPolicy, key: string): Promise<void> {
    const window = await this.increment(policy, key);
    if (window !== undefined && window.count > policy.limit) throw rateLimited(window.remainingMs);
  }

  /**
   * Refuses when the limit is already reached, without counting. For failures: check before
   * the attempt, then `recordFailure()` only if it fails.
   */
  async assertNotLimited(policy: RateLimitPolicy, key: string): Promise<void> {
    const window = await this.read(policy, key);
    if (window !== undefined && window.count >= policy.limit) throw rateLimited(window.remainingMs);
  }

  async recordFailure(policy: RateLimitPolicy, key: string): Promise<void> {
    await this.increment(policy, key);
  }

  /** Forgets the window, e.g. failed logins after a successful one. */
  async reset(policy: RateLimitPolicy, key: string): Promise<void> {
    const redisKey = redisKeyOf(policy, key);
    this.memory.delete(redisKey);
    try {
      await this.redis.del(redisKey);
    } catch (error) {
      this.warnRedisDown(error);
    }
  }

  private async increment(policy: RateLimitPolicy, key: string): Promise<WindowCount | undefined> {
    const redisKey = redisKeyOf(policy, key);
    try {
      const result = await this.redis.eval(INCREMENT_SCRIPT, {
        keys: [redisKey],
        arguments: [String(policy.windowMs)],
      });
      const [count, remainingMs] = scriptResultSchema.parse(result);
      return { count, remainingMs };
    } catch (error) {
      this.warnRedisDown(error);
      return policy.whenRedisIsDown === 'count-in-memory'
        ? this.memory.increment(redisKey, policy.windowMs)
        : undefined;
    }
  }

  private async read(policy: RateLimitPolicy, key: string): Promise<WindowCount | undefined> {
    const redisKey = redisKeyOf(policy, key);
    try {
      const result = await this.redis.eval(READ_SCRIPT, { keys: [redisKey], arguments: [] });
      const [count, remainingMs] = scriptResultSchema.parse(result);
      return { count, remainingMs };
    } catch (error) {
      this.warnRedisDown(error);
      return policy.whenRedisIsDown === 'count-in-memory' ? this.memory.read(redisKey) : undefined;
    }
  }

  private warnRedisDown(error: unknown): void {
    const now = Date.now();
    if (now - this.lastOutageWarning < OUTAGE_WARNING_INTERVAL_MS) return;
    this.lastOutageWarning = now;
    this.logger.warn({ err: error }, 'Rate limits degraded: Redis unavailable');
  }
}

function redisKeyOf(policy: RateLimitPolicy, key: string): string {
  return `ratelimit:${policy.scope}:${key}`;
}
