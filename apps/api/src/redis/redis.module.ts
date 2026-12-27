import { once } from 'node:events';

import { Inject, Logger, Module } from '@nestjs/common';
import type { DynamicModule, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { createClient } from 'redis';

/** Injection token for the shared Redis client. */
export const REDIS_CLIENT = Symbol('REDIS_CLIENT');

const MAX_RECONNECT_DELAY_MS = 5_000;

/**
 * Warn at most this often about failed (re)connects: the client retries every few seconds for as
 * long as Redis is down, which would otherwise be thousands of warnings an hour (#120).
 */
export const CONNECTION_WARNING_INTERVAL_MS = 60_000;

const logger = new Logger('Redis');

export function createRedisClient(url: string) {
  const client = createClient({
    url,
    // While disconnected, commands fail immediately instead of waiting in memory,
    // so callers can fall back (Redis is optional; see "Redis" in CLAUDE.md).
    disableOfflineQueue: true,
    socket: {
      connectTimeout: 2_000,
      // Never give up: exponential backoff from 100 ms, capped.
      reconnectStrategy: (retries) => Math.min(100 * 2 ** retries, MAX_RECONNECT_DELAY_MS),
    },
  });
  // Emitted on every failed (re)connect attempt. Without a listener the process crashes.
  let lastWarning = Number.NEGATIVE_INFINITY;
  client.on('error', (error: unknown) => {
    const now = Date.now();
    if (now - lastWarning < CONNECTION_WARNING_INTERVAL_MS) return;
    lastWarning = now;
    logger.warn({ err: error }, 'Redis connection error (repeats logged at most once a minute)');
  });
  return client;
}

export type RedisClient = ReturnType<typeof createRedisClient>;

/** Provides `REDIS_CLIENT` app-wide. Connects in the background: Redis being down never blocks boot. */
@Module({})
export class RedisModule implements OnModuleInit, OnApplicationShutdown {
  /** A connection is being opened right now: not while waiting for the next try, nor once open. */
  private opening = false;

  constructor(@Inject(REDIS_CLIENT) private readonly client: RedisClient) {
    client.on('reconnecting', () => (this.opening = true));
    client.on('connect', () => (this.opening = false));
    client.on('error', () => (this.opening = false));
  }

  static forRoot(redisUrl: string): DynamicModule {
    return {
      module: RedisModule,
      global: true,
      providers: [{ provide: REDIS_CLIENT, useFactory: () => createRedisClient(redisUrl) }],
      exports: [REDIS_CLIENT],
    };
  }

  onModuleInit(): void {
    this.opening = true;
    // Not awaited on purpose. It resolves once connected and retries forever until then;
    // it rejects only if the client is closed while still connecting.
    this.client.connect().catch((error: unknown) => {
      logger.debug({ err: error }, 'Redis connect stopped');
    });
  }

  async onApplicationShutdown(): Promise<void> {
    // destroy() does not stop a connection that is just being opened: it would open and stay. Both
    // events come within `connectTimeout`; `once` rejects on `error`.
    if (this.opening && this.client.isOpen) {
      await once(this.client, 'connect').catch(() => undefined);
    }
    // destroy() also stops a reconnect loop that is still running.
    if (this.client.isOpen) {
      this.client.destroy();
    }
  }
}
