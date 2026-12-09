import type { EventEmitter } from 'node:events';

import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createQueueRedisClient, queueConnection } from './queue-redis.js';

/** A closed port: the client never connects, so the test touches no Redis. */
const UNREACHABLE = 'redis://127.0.0.1:1';

// BullMQ removes its own `error` listener from a connection it has closed, while the client
// underneath keeps reconnecting, and BullMQ's adapter re-emits every failure. An `error` event
// with no listener throws, which ended the worker on a dropped connection (found in #155).
// Here nothing but our guard listens to the adapter, which is that situation.
describe('queueConnection', () => {
  const cleanups: (() => void)[] = [];

  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
    vi.restoreAllMocks();
  });

  it('handles a connection error that BullMQ no longer listens for', () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const client = createQueueRedisClient(UNREACHABLE);
    queueConnection(client);
    cleanups.push(() => {
      client.destroy();
    });

    // The way BullMQ's adapter receives it: from the node-redis client.
    expect(() => client.emit('error', new Error('Socket closed unexpectedly'))).not.toThrow();
    expect(JSON.stringify(warn.mock.calls)).toContain('Queue connection error');
  });

  it('guards every duplicate BullMQ makes of it', () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const client = createQueueRedisClient(UNREACHABLE);
    const duplicate = queueConnection(client).duplicate();
    cleanups.push(() => {
      duplicate.disconnect();
      client.destroy();
    });

    // The duplicate's own node-redis client is internal to BullMQ; emit on the adapter itself.
    const emitter = duplicate as unknown as EventEmitter;
    expect(() => emitter.emit('error', new Error('Socket closed unexpectedly'))).not.toThrow();
  });
});
