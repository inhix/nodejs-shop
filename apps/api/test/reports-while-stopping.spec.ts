import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { DynamicModule } from '@nestjs/common';
import { Logger } from 'nestjs-pino';
import type { Pool } from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { createApp } from '../src/app.factory.js';
import { AppModule } from '../src/app.module.js';
import { parseConfig } from '../src/config/config.js';
import { PG_POOL } from '../src/database/database.module.js';
import { ErrorReportsModule } from '../src/logging/error-reports.module.js';
import { WorkerModule } from '../src/worker/worker.module.js';
import { UNUSED_STORAGE } from './support/config.js';

// A file of its own: nestjs-pino keeps the logger of a process's first app.

const received: string[] = [];
let answered = 0;
const sentry = createServer((request, response) => {
  request.on('data', (chunk: Buffer) => received.push(chunk.toString()));
  // Slower than the rest of the shutdown.
  request.on('end', () => setTimeout(() => response.end('{}', () => (answered += 1)), 200));
});

beforeAll(() => new Promise<void>((done) => sentry.listen(0, '127.0.0.1', done)));
afterAll(() => new Promise((done) => sentry.close(done)));

function config() {
  const { port } = sentry.address() as AddressInfo;
  return parseConfig({
    ...UNUSED_STORAGE,
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'postgres://test:test@127.0.0.1:1/test',
    REDIS_URL: 'redis://127.0.0.1:1',
    SENTRY_DSN: `http://key@127.0.0.1:${String(port)}/1`,
  });
}

it('sends what was logged while the API stopped, before it is gone (#686 C8)', async () => {
  // Logged by one of the last modules to stop.
  const app = await createApp({ ...config(), LOG_LEVEL: 'fatal' });
  await app.init();
  vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  vi.spyOn(app.get<Pool>(PG_POOL), 'end').mockImplementation(() => {
    app.get(Logger).fatal({ step: 'stop' }, 'Database');
  });
  await app.close();
  expect(answered).toBe(1);
  expect(received.join('')).toContain('"level":"fatal"');
});

it('has the sending as the last thing both programs do', () => {
  for (const root of [AppModule.forRoot(config()), WorkerModule.forRoot(config())]) {
    expect((root.imports?.[0] as DynamicModule).module).toBe(ErrorReportsModule);
  }
});
