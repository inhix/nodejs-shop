import { hash } from '@node-rs/argon2';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  currentUserSchema,
  problemDetailsSchema,
  sessionSchema,
  userSchema,
  validationProblemSchema,
} from '@shop/contracts';
import type { Session } from '@shop/contracts';
import { eq, sql } from 'drizzle-orm';
import type { SetupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { parseConfig } from '../../src/config/config.js';
import { hashPassword } from '../../src/users/password.js';
import { hashSessionToken } from '../../src/users/session-policy.js';
import { sessions, users } from '../../src/users/users.schema.js';
import { hibpRange, hibpUnreachable, startHibpMock } from '../support/hibp.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { UNUSED_STORAGE } from '../support/config.js';

const PASSWORD = 'correct horse battery staple';
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

describe('accounts and sessions (real Postgres)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let hibp: SetupServer;
  let emailCounter = 0;

  beforeAll(async () => {
    database = await createTestDatabase();
    hibp = startHibpMock();
    app = await createApp(
      parseConfig({
        ...UNUSED_STORAGE,
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        DATABASE_URL: database.url,
        // Authentication never touches Redis (ADR 0012); nothing listens here.
        REDIS_URL: 'redis://127.0.0.1:1',
      }),
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterEach(() => {
    hibp.resetHandlers();
  });

  afterAll(async () => {
    await app.close();
    hibp.close();
    await database.stop();
  });

  function uniqueEmail(): string {
    emailCounter += 1;
    return `customer${String(emailCounter)}@example.com`;
  }

  async function register(body: Record<string, unknown> = {}) {
    return app.inject({
      method: 'POST',
      url: '/auth/register',
      headers: { 'user-agent': 'vitest' },
      payload: {
        email: uniqueEmail(),
        password: PASSWORD,
        firstName: 'Олена',
        lastName: 'Коваль',
        ...body,
      },
    });
  }

  async function registered(body: Record<string, unknown> = {}): Promise<Session> {
    const response = await register(body);
    expect(response.statusCode).toBe(201);
    return sessionSchema.parse(response.json());
  }

  async function login(email: string, password: string) {
    return app.inject({ method: 'POST', url: '/auth/login', payload: { email, password } });
  }

  async function me(token?: string) {
    return app.inject({
      method: 'GET',
      url: '/me',
      headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
    });
  }

  async function sessionRow(token: string) {
    const [row] = await database.db
      .select()
      .from(sessions)
      .where(eq(sessions.tokenHash, hashSessionToken(token)));
    return row;
  }

  describe('POST /auth/register', () => {
    it('creates a customer and its first session', async () => {
      const response = await register({ email: '  Olena.Koval+shop@Example.COM ' });
      expect(response.statusCode).toBe(201);
      const session = sessionSchema.parse(response.json());
      expect(session.user).toMatchObject({
        email: 'olena.koval+shop@example.com',
        firstName: 'Олена',
        role: 'customer',
        locale: 'uk',
      });
      expect(response.body).not.toContain('argon2');
      expect((await me(session.token)).json()).toMatchObject(session.user);
    });

    it('stores only the token hash and an Argon2id password hash', async () => {
      const session = await registered();
      const row = await sessionRow(session.token);
      expect(row?.userAgent).toBe('vitest');
      const stored = await database.pool.query<Record<string, unknown>>(
        'SELECT s.*, u.password_hash FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = $1',
        [row?.id],
      );
      const values = JSON.stringify(stored.rows);
      expect(values).not.toContain(session.token);
      expect(values).not.toContain(PASSWORD);
      expect(stored.rows[0]?.password_hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    });

    it('answers 409 email_taken for a registered email in any letter case', async () => {
      const first = await registered();
      const response = await register({ email: first.user.email.toUpperCase() });
      expect(response.statusCode).toBe(409);
      expect(problemDetailsSchema.parse(response.json()).code).toBe('email_taken');
    });

    it('rejects short passwords and fields a client may not set, such as role', async () => {
      const response = await register({ password: 'short', role: 'admin' });
      expect(response.statusCode).toBe(400);
      const pointers = validationProblemSchema.parse(response.json()).errors.map((e) => e.pointer);
      expect(pointers).toEqual(['/password', '/role']);
    });

    it('rejects a password known from a breach, creating no account', async () => {
      hibp.use(hibpRange(['known breached passphrase']));
      const email = uniqueEmail();
      const response = await register({ email, password: 'known breached passphrase' });
      expect(response.statusCode).toBe(400);
      expect(validationProblemSchema.parse(response.json()).errors).toEqual([
        {
          in: 'body',
          pointer: '/password',
          code: 'password_breached',
          detail: expect.any(String) as string,
        },
      ]);
      expect(await database.db.select().from(users).where(eq(users.email, email))).toEqual([]);
    });

    it('still signs up while HIBP is unreachable (fails open)', async () => {
      hibp.use(hibpUnreachable);
      expect((await register()).statusCode).toBe(201);
    });
  });

  describe('POST /auth/login', () => {
    it('creates a new session on every login', async () => {
      const first = await registered();
      const response = await login(first.user.email, PASSWORD);
      expect(response.statusCode).toBe(200);
      const second = sessionSchema.parse(response.json());
      expect(second.token).not.toBe(first.token);
      expect((await me(first.token)).statusCode).toBe(200);
      expect((await me(second.token)).statusCode).toBe(200);
    });

    it('gives the same 401 for a wrong password and an unknown email', async () => {
      const account = await registered();
      const wrongPassword = await login(account.user.email, 'not the password');
      const unknownEmail = await login('nobody@example.com', PASSWORD);
      for (const response of [wrongPassword, unknownEmail]) {
        expect(response.statusCode).toBe(401);
      }
      // Identical apart from the request ID, so the answer reveals nothing about the email.
      const withoutRequestId = (body: Record<string, unknown>) => ({ ...body, requestId: null });
      expect(withoutRequestId(wrongPassword.json())).toEqual(withoutRequestId(unknownEmail.json()));
      expect(problemDetailsSchema.parse(wrongPassword.json()).code).toBe('invalid_credentials');
    });

    it('replaces a hash made with older parameters', async () => {
      const email = uniqueEmail();
      const weak = await hash(PASSWORD, { memoryCost: 4096, timeCost: 1, parallelism: 1 });
      await database.db
        .insert(users)
        .values({ email, passwordHash: weak, firstName: 'Old', lastName: 'Hash' });
      expect((await login(email, PASSWORD)).statusCode).toBe(200);
      const [user] = await database.db.select().from(users).where(eq(users.email, email));
      expect(user?.passwordHash).toMatch(/m=19456,t=2,p=1/);
    });
  });

  describe('sessions', () => {
    it('answer 401 unauthenticated with WWW-Authenticate when no token is sent', async () => {
      // A malformed header is not a token at all.
      for (const response of [await me(), await me('not-a-token')]) {
        expect(response.statusCode).toBe(401);
        expect(response.headers['www-authenticate']).toBe('Bearer');
        expect(problemDetailsSchema.parse(response.json()).code).toBe('unauthenticated');
      }
    });

    it('answer 401 session_expired for a token that is no longer valid, also on guest routes (#185 J8)', async () => {
      const ended = await registered();
      await app.inject({
        method: 'POST',
        url: '/auth/logout',
        headers: { authorization: `Bearer ${ended.token}` },
      });
      const cart = (token?: string) =>
        app.inject({
          method: 'GET',
          url: '/store/cart',
          headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
        });

      for (const response of [
        await me(ended.token),
        await me('A'.repeat(43)),
        await cart(ended.token),
      ]) {
        expect(response.statusCode).toBe(401);
        expect(response.headers['www-authenticate']).toBe('Bearer error="invalid_token"');
        expect(problemDetailsSchema.parse(response.json()).code).toBe('session_expired');
      }
      // Without a token, the same guest route answers as for any guest.
      expect((await cart()).statusCode).toBe(200);
    });

    it('lets a client holding a stale token sign in or up again (#185 J8)', async () => {
      const ended = await registered();
      await app.inject({
        method: 'POST',
        url: '/auth/logout',
        headers: { authorization: `Bearer ${ended.token}` },
      });
      const again = await app.inject({
        method: 'POST',
        url: '/auth/login',
        headers: { authorization: `Bearer ${ended.token}` },
        payload: { email: ended.user.email, password: PASSWORD },
      });
      expect(again.statusCode).toBe(200);
    });

    it('show each user only their own account', async () => {
      const alice = await registered();
      const bob = await registered();
      expect(userSchema.parse((await me(alice.token)).json()).id).toBe(alice.user.id);
      expect(userSchema.parse((await me(bob.token)).json()).id).toBe(bob.user.id);
    });

    it('end on logout, leaving the user’s other sessions alone', async () => {
      const first = await registered();
      const second = sessionSchema.parse((await login(first.user.email, PASSWORD)).json());
      const logout = await app.inject({
        method: 'POST',
        url: '/auth/logout',
        headers: { authorization: `Bearer ${first.token}` },
      });
      expect(logout.statusCode).toBe(204);
      expect((await me(first.token)).statusCode).toBe(401);
      expect((await me(second.token)).statusCode).toBe(200);
    });

    it('stop working once expired', async () => {
      const session = await registered();
      await database.db
        .update(sessions)
        .set({ expiresAt: sql`now() - interval '1 second'` })
        .where(eq(sessions.tokenHash, hashSessionToken(session.token)));
      expect((await me(session.token)).statusCode).toBe(401);
    });

    it('are extended only once less than half of the idle window is left', async () => {
      const session = await registered();
      const fresh = await sessionRow(session.token);
      await me(session.token);
      expect((await sessionRow(session.token))?.expiresAt).toEqual(fresh?.expiresAt);

      await database.db
        .update(sessions)
        .set({ expiresAt: new Date(Date.now() + DAY) })
        .where(eq(sessions.tokenHash, hashSessionToken(session.token)));
      await me(session.token);
      const extended = await sessionRow(session.token);
      expect(extended?.expiresAt.getTime()).toBeGreaterThan(Date.now() + 29 * DAY);
    });

    it('give staff 2 idle hours and end at the 12-hour limit however active', async () => {
      const email = uniqueEmail();
      await database.db.insert(users).values({
        email,
        passwordHash: await hashPassword(PASSWORD),
        firstName: 'Staff',
        lastName: 'Member',
        role: 'staff',
      });
      const session = sessionSchema.parse((await login(email, PASSWORD)).json());
      const row = await sessionRow(session.token);
      expect(row?.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 2 * HOUR);
      expect(row?.absoluteExpiresAt?.getTime()).toBeGreaterThan(Date.now() + 11 * HOUR);

      // The absolute limit has passed. The database keeps expires_at at or before it
      // (sessions_expiry_within_absolute), so both move into the past together.
      await database.db
        .update(sessions)
        .set({
          absoluteExpiresAt: sql`now() - interval '1 second'`,
          expiresAt: sql`now() - interval '1 second'`,
        })
        .where(eq(sessions.id, row?.id ?? ''));
      expect((await me(session.token)).statusCode).toBe(401);
    });

    it('extend a staff session by the staff idle window, never to the 12-hour limit', async () => {
      const email = uniqueEmail();
      await database.db.insert(users).values({
        email,
        passwordHash: await hashPassword(PASSWORD),
        firstName: 'Staff',
        lastName: 'Member',
        role: 'staff',
      });
      const session = sessionSchema.parse((await login(email, PASSWORD)).json());
      const id = (await sessionRow(session.token))?.id ?? '';
      const setExpiry = (minutes: number) =>
        database.db
          .update(sessions)
          .set({ expiresAt: new Date(Date.now() + minutes * 60_000) })
          .where(eq(sessions.id, id));

      // More than half of the 2-hour window left: not extended.
      await setExpiry(90);
      const before = (await sessionRow(session.token))?.expiresAt.getTime() ?? 0;
      expect((await me(session.token)).statusCode).toBe(200);
      expect((await sessionRow(session.token))?.expiresAt.getTime()).toBe(before);

      // Less than half left: extended to 2 hours from now, as for staff, not 30 days.
      await setExpiry(30);
      expect((await me(session.token)).statusCode).toBe(200);
      const extended = (await sessionRow(session.token))?.expiresAt.getTime() ?? 0;
      expect(extended).toBeGreaterThan(Date.now() + 2 * HOUR - 60_000);
      expect(extended).toBeLessThanOrEqual(Date.now() + 2 * HOUR);
    });

    it('report the expiry on GET /me, as extended by that request', async () => {
      const session = await registered();
      const reported = currentUserSchema.parse((await me(session.token)).json()).session;
      expect(reported).toEqual({ expiresAt: session.expiresAt, absoluteExpiresAt: null });

      await database.db
        .update(sessions)
        .set({ expiresAt: new Date(Date.now() + DAY) })
        .where(eq(sessions.tokenHash, hashSessionToken(session.token)));
      const extended = currentUserSchema.parse((await me(session.token)).json()).session;
      const stored = await sessionRow(session.token);
      expect(Date.parse(extended.expiresAt)).toBe(stored?.expiresAt.getTime());
      expect(Date.parse(extended.expiresAt)).toBeGreaterThan(Date.now() + 29 * DAY);
    });

    it('never report a staff session ending after its absolute limit', async () => {
      const email = uniqueEmail();
      await database.db.insert(users).values({
        email,
        passwordHash: await hashPassword(PASSWORD),
        firstName: 'Staff',
        lastName: 'Member',
        role: 'staff',
      });
      const session = sessionSchema.parse((await login(email, PASSWORD)).json());
      // 11h40m into the 12 hours: 10 idle minutes left, so this request extends the session,
      // but only up to the limit 20 minutes away, not by the 2-hour idle window.
      const absoluteExpiresAt = new Date(Date.now() + 20 * 60_000);
      await database.db
        .update(sessions)
        .set({ expiresAt: new Date(Date.now() + 10 * 60_000), absoluteExpiresAt })
        .where(eq(sessions.tokenHash, hashSessionToken(session.token)));

      const reported = currentUserSchema.parse((await me(session.token)).json()).session;
      expect(reported).toEqual({
        expiresAt: absoluteExpiresAt.toISOString(),
        absoluteExpiresAt: absoluteExpiresAt.toISOString(),
      });
      expect((await sessionRow(session.token))?.expiresAt).toEqual(absoluteExpiresAt);
    });

    it('record when a session was last used, to within an hour', async () => {
      const session = await registered();
      const id = (await sessionRow(session.token))?.id ?? '';
      const lastSeen = async () => (await sessionRow(session.token))?.lastSeenAt.getTime() ?? 0;

      // Seen 10 minutes ago: not written again (most requests write nothing).
      const recently = new Date(Date.now() - 10 * 60_000);
      await database.db.update(sessions).set({ lastSeenAt: recently }).where(eq(sessions.id, id));
      expect((await me(session.token)).statusCode).toBe(200);
      expect(await lastSeen()).toBe(recently.getTime());

      // Seen 2 hours ago, with the expiry far off: written now, without extending the expiry.
      await database.db
        .update(sessions)
        .set({ lastSeenAt: new Date(Date.now() - 2 * HOUR) })
        .where(eq(sessions.id, id));
      const expiresAt = (await sessionRow(session.token))?.expiresAt.getTime();
      expect((await me(session.token)).statusCode).toBe(200);
      expect(await lastSeen()).toBeGreaterThan(Date.now() - 60_000);
      expect((await sessionRow(session.token))?.expiresAt.getTime()).toBe(expiresAt);
    });
  });
});
