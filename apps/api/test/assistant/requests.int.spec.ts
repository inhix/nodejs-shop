import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  assistantEventSchema,
  assistantStatusSchema,
  problemDetailsSchema,
  sentRequestSchema,
  sessionSchema,
} from '@shop/contracts';
import type { Role } from '@shop/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { parseConfig } from '../../src/config/config.js';
import { withDrafts } from '../../src/dev/fake-claude-drafts.js';
import { createFakeClaude } from '../../src/dev/fake-claude.js';
import { createFakeGithub } from '../../src/dev/fake-github.js';
import { RATE_LIMITS } from '../../src/http/rate-limit/policies.js';
import { auditLog } from '../../src/platform/audit/audit.schema.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { pastSecondFactor } from '../support/second-factor.js';

const PASSWORD = 'correct horse battery staple';
const SEND = '/admin/assistant/requests';
const REQUEST = {
  kind: 'idea',
  title: 'Подарункові сертифікати',
  text: 'Покупці часто питають про сертифікати.',
  english: 'Customers often ask for gift cards.',
  original: 'хочу щоб були сертифікати',
};

function listen(server: Server): Promise<string> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${String((server.address() as AddressInfo).port)}`);
    });
  });
}

describe('requests to the developer (#549)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let passwordHash: string;
  let people = 0;
  /** When set, GitHub answers with this status instead. */
  let broken: number | undefined;
  const fakeGithub = createFakeGithub();
  const github = createServer((request, response) => {
    if (broken === undefined) void fakeGithub.handler(request, response);
    else response.writeHead(broken).end();
  });
  const fakeClaude = withDrafts(createFakeClaude());
  const claude = createServer((request, response) => void fakeClaude(request, response));

  beforeAll(async () => {
    database = await createTestDatabase();
    passwordHash = await hashPassword(PASSWORD);
    app = await start({
      ANTHROPIC_API_KEY: 'fake',
      ANTHROPIC_API_URL: await listen(claude),
      REQUESTS_GITHUB_REPOSITORY: 'shop/requests',
      REQUESTS_GITHUB_TOKEN: 'fake',
      GITHUB_API_URL: await listen(github),
    });
  });

  beforeEach(() => {
    fakeGithub.issues.length = 0;
    broken = undefined;
  });

  afterAll(async () => {
    await app.close();
    await database.stop();
    for (const server of [github, claude]) {
      server.closeAllConnections();
      server.close();
    }
  });

  async function start(env: Record<string, string>): Promise<NestFastifyApplication> {
    const started = await createApp(
      parseConfig({
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        DATABASE_URL: database.url,
        // Closed: the daily limit must hold without Redis too.
        REDIS_URL: 'redis://127.0.0.1:1',
        ...UNUSED_STORAGE,
        ...env,
      }),
    );
    await started.init();
    await started.getHttpAdapter().getInstance().ready();
    return started;
  }

  async function signIn(role: Role) {
    const email = `requests-${String(people++)}@example.com`;
    const [user] = await database.db
      .insert(users)
      .values({ email, passwordHash, role, firstName: 'Олена', lastName: 'Коваль' })
      .returning({ id: users.id });
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email, password: PASSWORD },
    });
    const { token } = sessionSchema.parse(login.json());
    const session = await pastSecondFactor(database.db, token);
    return { id: user?.id ?? '', headers: { authorization: `Bearer ${session}` } };
  }

  const send = (headers: Record<string, string>, payload: object = REQUEST, to = app) =>
    to.inject({ method: 'POST', url: SEND, headers, payload });

  it('becomes an issue, and the audit log knows who sent it', async () => {
    const { id, headers } = await signIn('admin');
    const response = await send(headers);
    expect(response.statusCode).toBe(201);
    const { number, url } = sentRequestSchema.parse(response.json());
    expect(url).toMatch(/\/shop\/requests\/issues\/1$/);
    expect(fakeGithub.issues).toHaveLength(1);
    const [issue] = fakeGithub.issues;
    expect(issue).toMatchObject({ title: REQUEST.title, labels: ['staff-idea'] });
    expect(issue?.body).toContain(REQUEST.text);
    expect(issue?.body).toContain(REQUEST.english);
    expect(issue?.body).toContain(`> ${REQUEST.original}`);
    // The issue may be public: nobody's name or address is in it.
    expect(JSON.stringify(issue)).not.toMatch(/Коваль|example\.com/);
    const entries = await database.db.select().from(auditLog).where(eq(auditLog.actorId, id));
    expect(entries).toMatchObject([
      { action: 'developer_request.sent', changes: { issue: { from: null, to: number } } },
    ]);
  });

  it('is for administrators only', async () => {
    expect((await send({})).statusCode).toBe(401);
    expect((await send((await signIn('customer')).headers)).statusCode).toBe(403);
    expect((await send((await signIn('staff')).headers)).statusCode).toBe(403);
    expect(fakeGithub.issues).toEqual([]);
  });

  it.each([
    ['another kind', { ...REQUEST, kind: 'order' }],
    ['no text', { ...REQUEST, text: ' ' }],
    ['a title of several lines', { ...REQUEST, title: 'Раз\nдва' }],
    ['a repository of its own', { ...REQUEST, repository: 'other/place' }],
  ])('refuses %s', async (_name, payload) => {
    expect((await send((await signIn('admin')).headers, payload)).statusCode).toBe(400);
    expect(fakeGithub.issues).toEqual([]);
  });

  it.each([
    [404, 'request_not_sent'],
    [502, 'request_maybe_sent'],
  ])('says so when GitHub answers %i', async (status, code) => {
    broken = status;
    const response = await send((await signIn('admin')).headers);
    expect(response.statusCode).toBe(503);
    expect(problemDetailsSchema.parse(response.json()).code).toBe(code);
  });

  it('stops at the daily limit of each administrator', async () => {
    const { headers } = await signIn('admin');
    for (let i = 0; i < RATE_LIMITS.developerRequestsPerUser.limit; i++) {
      expect((await send(headers)).statusCode).toBe(201);
    }
    expect((await send(headers)).statusCode).toBe(429);
    expect((await send((await signIn('admin')).headers)).statusCode).toBe(201);
  });

  it('is drafted by the helper for an administrator, and never sent by it', async () => {
    const ask = async (role: Role) => {
      const { headers } = await signIn(role);
      const status = await app.inject({ method: 'GET', url: '/admin/assistant', headers });
      const answer = await app.inject({
        method: 'POST',
        url: '/admin/assistant/questions',
        headers,
        payload: { page: '/', messages: [{ role: 'user', text: 'Ідея: додати сертифікати' }] },
      });
      const lines = answer.body.trimEnd().split('\n');
      return {
        requests: assistantStatusSchema.parse(status.json()).requests,
        drafts: lines
          .map((line) => assistantEventSchema.parse(JSON.parse(line)))
          .filter(({ type }) => type === 'draft'),
      };
    };
    const admin = await ask('admin');
    expect(admin.requests).toBe(true);
    expect(admin.drafts).toMatchObject([{ draft: { kind: 'idea', title: 'додати сертифікати' } }]);
    expect(await ask('staff')).toEqual({ requests: false, drafts: [] });
    expect(fakeGithub.issues).toEqual([]);
  });

  it('is off without a repository', async () => {
    const without = await start({});
    try {
      const { headers } = await signIn('admin');
      const response = await send(headers, REQUEST, without);
      expect(response.statusCode).toBe(503);
      expect(problemDetailsSchema.parse(response.json()).code).toBe('requests_not_configured');
    } finally {
      await without.close();
    }
  });
});
