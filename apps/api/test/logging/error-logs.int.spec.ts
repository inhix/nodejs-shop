import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { problemDetailsSchema } from '@shop/contracts';
import type { SetupServer } from 'msw/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { AppModule } from '../../src/app.module.js';
import { parseConfig } from '../../src/config/config.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { startHibpMock } from '../support/hibp.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

/** Values a failed sign-up sends to Postgres. None of them may reach the logs. */
const SIGN_UP = {
  email: 'leak-check@example.com',
  password: 'violet staircase umbrella 42',
  firstName: 'Zelda',
  lastName: 'Quintessa',
};

describe('error logs (real Postgres)', () => {
  let database: MigratedDatabase;
  let hibp: SetupServer;
  let app: NestFastifyApplication;
  const lines: string[] = [];

  beforeAll(async () => {
    database = await createTestDatabase();
    hibp = startHibpMock();
    const config = parseConfig({
      ...UNUSED_STORAGE,
      NODE_ENV: 'test',
      LOG_LEVEL: 'info',
      DATABASE_URL: database.url,
      REDIS_URL: 'redis://127.0.0.1:1',
    });
    const destination = {
      write: (line: string) => {
        lines.push(line);
      },
    };
    app = await createApp(config, AppModule.forRoot(config, destination));
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app.close();
    hibp.close();
    await database.stop();
  });

  it('logs requests without query strings, tokens, cookies or unknown headers (#100)', async () => {
    lines.length = 0;
    const response = await app.inject({
      method: 'GET',
      url: '/admin/users?q=query-marker%40example.com',
      headers: {
        authorization: 'Bearer token-marker-token-marker-token-marker-12',
        cookie: 'session=cookie-marker',
        'x-api-key': 'header-marker',
        'user-agent': 'log-test-agent',
      },
    });
    expect(response.statusCode).toBe(401);
    const logged = lines.join('\n');
    for (const marker of ['query-marker', 'token-marker', 'cookie-marker', 'header-marker']) {
      expect(logged).not.toContain(marker);
    }
    const request = lines
      .map((line) => JSON.parse(line) as { req?: { url?: string; headers?: unknown } })
      .find((line) => line.req !== undefined)?.req;
    expect(request?.url).toBe('/admin/users');
    expect(request?.headers).toMatchObject({ 'user-agent': 'log-test-agent' });
    // Why it was refused, beside the status (#588).
    expect(lines.map((line) => JSON.parse(line) as unknown)).toContainEqual(
      expect.objectContaining({ msg: 'Request refused', status: 401, code: 'unauthenticated' }),
    );
  });

  it('logs a failed query with its SQL and Postgres code, never the values it was sent', async () => {
    // Any failure other than a taken email reaches the logs as a 500. A check constraint makes
    // one happen on demand; in production it would be a dropped connection or a timeout.
    await database.pool.query(
      `ALTER TABLE users ADD CONSTRAINT log_test_rejects_this_name CHECK (first_name <> 'Zelda')`,
    );
    lines.length = 0;

    const response = await app.inject({ method: 'POST', url: '/auth/register', payload: SIGN_UP });
    expect(response.statusCode).toBe(500);
    expect(problemDetailsSchema.parse(response.json()).code).toBe('internal_server_error');

    const logged = lines.join('\n');
    const entry = lines
      .map((line) => JSON.parse(line) as { msg?: string; err?: Record<string, unknown> })
      .find((line) => line.msg === 'Unhandled exception');
    expect(entry?.err).toMatchObject({
      type: 'DrizzleQueryError',
      query: expect.stringContaining('insert into "users"') as unknown,
      code: '23514',
      constraint: 'log_test_rejects_this_name',
      table: 'users',
    });
    expect(entry?.err?.message).toContain(': new row for relation "users" violates check');

    for (const value of [SIGN_UP.email, SIGN_UP.password, SIGN_UP.firstName, SIGN_UP.lastName]) {
      expect(logged).not.toContain(value);
    }
    expect(logged).not.toContain('$argon2id');
    expect(logged).not.toContain('params');
    expect(logged).not.toContain('Failing row contains');
  });
});
