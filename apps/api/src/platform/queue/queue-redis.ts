import { Logger } from '@nestjs/common';
import { createNodeRedisClient } from 'bullmq';
import type { IRedisClient } from 'bullmq';
import { createClient } from 'redis';

import { CONNECTION_WARNING_INTERVAL_MS } from '../../redis/redis.module.js';
import { isMissingScript } from './redis-errors.js';

const MAX_RECONNECT_DELAY_MS = 5_000;

const logger = new Logger('QueueRedis');

/** Logs connection errors at most once a minute: they repeat for as long as Redis is down. */
function rateLimitedWarning(message: string): (error: unknown) => void {
  let lastWarning = Number.NEGATIVE_INFINITY;
  return (error) => {
    const now = Date.now();
    if (now - lastWarning < CONNECTION_WARNING_INTERVAL_MS) return;
    lastWarning = now;
    logger.warn({ err: error }, `${message} (repeats logged at most once a minute)`);
  };
}

/**
 * A Redis client for one BullMQ queue or worker. Each gets its own: a worker holds a blocking
 * connection while it waits for jobs, which nothing else may share.
 *
 * Unlike the API's client (redis.module.ts), commands issued while disconnected wait for the
 * reconnect instead of failing at once: a worker has no caller waiting, and BullMQ expects to
 * ride out a dropped connection.
 */
export function createQueueRedisClient(url: string) {
  const client = createClient({
    url,
    socket: {
      connectTimeout: 2_000,
      // Never give up: exponential backoff from 100 ms, capped.
      reconnectStrategy: (retries) => Math.min(100 * 2 ** retries, MAX_RECONNECT_DELAY_MS),
    },
  });
  // Emitted on every failed (re)connect. Without a listener the process would crash.
  client.on('error', rateLimitedWarning('Queue Redis connection error'));
  return client;
}

export type QueueRedisClient = ReturnType<typeof createQueueRedisClient>;

/**
 * Wraps a client in BullMQ's node-redis adapter (BullMQ 6 accepts node-redis, ADR 0006) with
 * an `error` listener that is never removed, on it and on every duplicate BullMQ makes of it.
 *
 * Why: BullMQ removes its own listener from a connection it is done with, but the client
 * underneath keeps reconnecting, and the adapter re-emits each failure. An `error` event with
 * no listener throws, so a Redis outage crashed the process. Found by the "connections cut"
 * test in job-runner.int.spec.ts (#155).
 *
 * It also keeps BullMQ's Lua scripts in Redis (`keepScripts`).
 */
export function queueConnection(client: QueueRedisClient): IRedisClient {
  return guard(
    keepScripts(createNodeRedisClient(client)),
    rateLimitedWarning('Queue connection error'),
  );
}

function guard(adapter: IRedisClient, onError: (error: unknown) => void): IRedisClient {
  adapter.on('error', onError);
  const duplicate = adapter.duplicate.bind(adapter);
  adapter.duplicate = (...args: unknown[]) => guard(duplicate(...args), onError);
  return adapter;
}

/**
 * Loads BullMQ's scripts again whenever the connection comes back, and when a `MULTI` finds one
 * missing. BullMQ loads them once, when it registers them, and a restarted or replaced Redis has
 * none. A single command falls back to sending the whole script, but one inside a `MULTI`
 * (`addBulk`, so the outbox relay) cannot: every such add would fail until a restart (#565).
 *
 * Only the queue's own connection needs this: scripts belong to the server, not to a connection.
 */
function keepScripts(adapter: IRedisClient): IRedisClient {
  const scripts = new Map<string, Parameters<IRedisClient['defineCommand']>[1]>();
  const define = adapter.defineCommand.bind(adapter);
  adapter.defineCommand = (name, definition) => {
    scripts.set(name, definition);
    define(name, definition);
  };
  // Registering a script again only sends `SCRIPT LOAD`, which is harmless for one already there.
  const reload = (): void => {
    for (const [name, definition] of scripts) define(name, definition);
  };
  adapter.on('ready', reload);

  const multi = adapter.multi.bind(adapter);
  adapter.multi = () => {
    const transaction = multi();
    const exec = transaction.exec.bind(transaction);
    transaction.exec = async () => {
      try {
        return await exec();
      } catch (error) {
        if (isMissingScript(error)) reload();
        throw error;
      }
    };
    return transaction;
  };
  return adapter;
}
