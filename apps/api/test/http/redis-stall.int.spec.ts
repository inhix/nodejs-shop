import { createServer } from 'node:net';
import type { AddressInfo, Server, Socket } from 'node:net';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { parseConfig } from '../../src/config/config.js';
import { REDIS_DEADLINE_MS } from '../../src/http/rate-limit/rate-limiter.js';
import { REDIS_CLIENT } from '../../src/redis/redis.module.js';
import type { RedisClient } from '../../src/redis/redis.module.js';
import { UNUSED_STORAGE } from '../support/config.js';

/**
 * A Redis stand-in that answers every command with OK until it is told to go silent. Then it
 * keeps the connection open and never answers again, as a Redis can during a failover or when
 * the network path drops packets.
 */
function fakeRedis() {
  let silent = false;
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    let pending = '';
    socket.on('data', (chunk) => {
      pending += chunk.toString('latin1');
      // Each command is a RESP array: "*<n>\r\n" followed by n "$<len>\r\n<data>\r\n".
      for (;;) {
        const parsed = /^\*(\d+)\r\n/.exec(pending);
        if (parsed === null) return;
        let offset = parsed[0].length;
        let complete = true;
        for (let argument = 0; argument < Number(parsed[1]); argument += 1) {
          const header = /^\$(\d+)\r\n/.exec(pending.slice(offset));
          if (
            header === null ||
            pending.length < offset + header[0].length + Number(header[1]) + 2
          ) {
            complete = false;
            break;
          }
          offset += header[0].length + Number(header[1]) + 2;
        }
        if (!complete) return;
        pending = pending.slice(offset);
        if (!silent) socket.write('+OK\r\n');
      }
    });
  });
  return {
    async listen(): Promise<number> {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      return (server.address() as AddressInfo).port;
    },
    goSilent() {
      silent = true;
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) =>
        server.close(() => {
          resolve();
        }),
      );
    },
  };
}

describe('a Redis that stops answering (#98)', () => {
  const redis = fakeRedis();
  let app: NestFastifyApplication;

  beforeAll(async () => {
    const port = await redis.listen();
    app = await createApp(
      parseConfig({
        ...UNUSED_STORAGE,
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        // Never reached: these requests need no database.
        DATABASE_URL: 'postgres://test:test@127.0.0.1:1/test',
        REDIS_URL: `redis://127.0.0.1:${String(port)}`,
      }),
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    const client = app.get<RedisClient>(REDIS_CLIENT);
    const deadline = Date.now() + 10_000;
    while (!client.isReady) {
      if (Date.now() > deadline) throw new Error('The client did not connect to the fake Redis');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  });

  afterAll(async () => {
    await app.close();
    await redis.close();
  });

  it('keeps answering every request, letting the per-IP limit fail open', async () => {
    redis.goSilent();
    for (let request = 0; request < 3; request += 1) {
      const started = Date.now();
      // Without a deadline this request waits for Redis forever; fail the test in 5 s instead.
      const response = await Promise.race([
        app.inject({ method: 'GET', url: '/me', remoteAddress: '10.20.0.1' }),
        new Promise<never>((_resolve, reject) =>
          setTimeout(() => {
            reject(new Error('The request waited for the silent Redis'));
          }, 5_000),
        ),
      ]);
      expect(response.statusCode).toBe(401);
      expect(Date.now() - started).toBeLessThan(REDIS_DEADLINE_MS + 1_000);
    }
  });
});
