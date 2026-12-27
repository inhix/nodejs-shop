import { createServer } from 'node:net';
import type { AddressInfo, Socket } from 'node:net';

import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CONNECTION_WARNING_INTERVAL_MS, createRedisClient, RedisModule } from './redis.module.js';

describe('createRedisClient', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('warns about connection errors at most once a minute (#120)', () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    // Never connected: only the error listener is under test.
    const client = createRedisClient('redis://127.0.0.1:1');
    const refused = new Error('connect ECONNREFUSED 127.0.0.1:1');

    client.emit('error', refused);
    client.emit('error', refused);
    vi.advanceTimersByTime(CONNECTION_WARNING_INTERVAL_MS - 1);
    client.emit('error', refused);
    expect(warn).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    client.emit('error', refused);
    expect(warn).toHaveBeenCalledTimes(2);
  });
});

describe('RedisModule', () => {
  it('leaves no connection behind when it stops while one is being opened', async () => {
    const open = new Set<Socket>();
    let opened = 0;
    const server = createServer((socket) => {
      opened += 1;
      open.add(socket);
      socket.on('error', () => undefined);
      socket.on('close', () => open.delete(socket));
      socket.resume();
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address() as AddressInfo;
    try {
      const module = new RedisModule(createRedisClient(`redis://127.0.0.1:${String(port)}`));
      module.onModuleInit();
      await module.onApplicationShutdown();
      await new Promise((done) => setTimeout(done, 200));
      expect(opened).toBe(1);
      expect(open.size).toBe(0);
    } finally {
      for (const socket of open) socket.destroy();
      server.close();
    }
  });

  it('stops at once while Redis is down', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const client = createRedisClient('redis://127.0.0.1:1');
    const module = new RedisModule(client);
    module.onModuleInit();
    await vi.waitUntil(() => warn.mock.calls.length > 0);
    const started = Date.now();
    await module.onApplicationShutdown();
    expect(Date.now() - started).toBeLessThan(50);
    expect(client.isOpen).toBe(false);
  });
});
