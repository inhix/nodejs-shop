import { connect, createServer } from 'node:net';
import type { AddressInfo, Server, Socket } from 'node:net';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { RedisContainer } from '@testcontainers/redis';
import type { StartedRedisContainer } from '@testcontainers/redis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../src/app.factory.js';
import { parseConfig } from '../src/config/config.js';
import { REDIS_CLIENT } from '../src/redis/redis.module.js';
import type { RedisClient } from '../src/redis/redis.module.js';
import { composeImage } from './support/images.js';
import { UNUSED_STORAGE } from './support/config.js';

/**
 * A TCP proxy in front of the real Redis that can cut every open connection at once, as a
 * failover or a dropped network path does, while still accepting new ones.
 */
function cuttableProxy(target: { host: string; port: number }) {
  const open = new Set<Socket>();
  let accepted = 0;
  const server: Server = createServer((client) => {
    accepted += 1;
    const upstream = connect(target.port, target.host);
    for (const socket of [client, upstream]) {
      open.add(socket);
      socket.on('close', () => open.delete(socket));
      socket.on('error', () => undefined);
    }
    client.pipe(upstream).pipe(client);
  });
  return {
    async listen(): Promise<number> {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      return (server.address() as AddressInfo).port;
    },
    cutAll(): void {
      for (const socket of open) socket.destroy();
    },
    accepted: () => accepted,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

// A client that gave up after the first lost connection would leave rate limits per instance
// until a restart; that went unnoticed by every test (#120, E4).
describe('Redis reconnect (real Redis)', () => {
  let redis: StartedRedisContainer;
  let proxy: ReturnType<typeof cuttableProxy>;
  let app: NestFastifyApplication;

  beforeAll(async () => {
    redis = await new RedisContainer(composeImage('redis')).start();
    proxy = cuttableProxy({ host: redis.getHost(), port: redis.getFirstMappedPort() });
    const port = await proxy.listen();
    app = await createApp(
      parseConfig({
        ...UNUSED_STORAGE,
        LOG_LEVEL: 'silent',
        DATABASE_URL: 'postgres://test:test@127.0.0.1:1/test',
        REDIS_URL: `redis://127.0.0.1:${String(port)}`,
      }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    await proxy.close();
    await redis.stop();
  });

  it('reconnects on its own after every connection is cut', async () => {
    const client = app.get<RedisClient>(REDIS_CLIENT);
    await expect.poll(() => client.ping().catch(() => 'down'), { timeout: 10_000 }).toBe('PONG');
    const before = proxy.accepted();

    proxy.cutAll();

    await expect.poll(() => client.ping().catch(() => 'down'), { timeout: 10_000 }).toBe('PONG');
    expect(proxy.accepted()).toBeGreaterThan(before);
  });
});
