import { withinDeadline } from '../../http/rate-limit/rate-limiter.js';
import type { RedisClient } from '../../redis/redis.module.js';

/** Where the cashier's token is kept between jobs and workers (ADR 0021). */
export interface TokenStore {
  get(): Promise<string | undefined>;
  set(token: string): Promise<void>;
  clear(): Promise<void>;
}

const KEY = 'checkbox:token';
/** Rotated weekly, as Checkbox recommends (docs/vendor/checkbox/api.md, "Workflow"). */
const TTL_S = 7 * 24 * 60 * 60;

/**
 * The token in Redis (`checkbox:token`, 7 days), shared by every worker so none signs in on
 * start (the docs disagree on whether a new sign-in revokes old tokens). If Redis is down or does
 * not answer in time (#427 O6), this process uses its own copy, so receipts still work (CLAUDE.md:
 * degrade gracefully).
 */
export class RedisTokenStore implements TokenStore {
  private local: string | undefined;

  constructor(private readonly redis: RedisClient) {}

  async get(): Promise<string | undefined> {
    try {
      const token = await withinDeadline(this.redis.get(KEY));
      return token ?? this.local;
    } catch {
      return this.local;
    }
  }

  async set(token: string): Promise<void> {
    this.local = token;
    try {
      await withinDeadline(
        this.redis.set(KEY, token, { expiration: { type: 'EX', value: TTL_S } }),
      );
    } catch {
      // Kept locally; the next worker signs in on its own.
    }
  }

  async clear(): Promise<void> {
    this.local = undefined;
    try {
      await withinDeadline(this.redis.del(KEY));
    } catch {
      // Nothing more to do.
    }
  }
}
