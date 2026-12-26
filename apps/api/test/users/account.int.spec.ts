import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  activeSessionListSchema,
  MAX_LISTED_SESSIONS,
  problemDetailsSchema,
  sessionSchema,
  validationProblemSchema,
} from '@shop/contracts';
import type { Session } from '@shop/contracts';
import type { SetupServer } from 'msw/node';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { parseConfig } from '../../src/config/config.js';
import { RATE_LIMITS } from '../../src/http/rate-limit/policies.js';
import { outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { hashSessionToken, newSessionToken } from '../../src/users/session-policy.js';
import { sessions } from '../../src/users/users.schema.js';
import { hibpRange, startHibpMock } from '../support/hibp.js';
import { failInsertsInto, createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { UNUSED_STORAGE } from '../support/config.js';

const PASSWORD = 'correct horse battery staple';
const NEW_PASSWORD = 'a different long passphrase';

describe('password changes and sessions (real Postgres, HIBP mocked)', () => {
  let database: MigratedDatabase;
  let hibp: SetupServer;
  let app: NestFastifyApplication;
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

  function bearer(token: string) {
    return { authorization: `Bearer ${token}` };
  }

  async function registered(): Promise<Session> {
    emailCounter += 1;
    const response = await app.inject({
      method: 'POST',
      url: '/auth/register',
      // Its own IP: the sign-up limit (10 per IP an hour) must not decide these tests (#95).
      remoteAddress: `10.7.${String(Math.floor(emailCounter / 250))}.${String(emailCounter % 250)}`,
      headers: { 'user-agent': 'device-1' },
      payload: {
        email: `account${String(emailCounter)}@example.com`,
        password: PASSWORD,
        firstName: 'Ірина',
        lastName: 'Шевченко',
      },
    });
    return sessionSchema.parse(response.json());
  }

  async function login(email: string, password: string, userAgent = 'device-2') {
    return app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: { 'user-agent': userAgent },
      payload: { email, password },
    });
  }

  async function signedInAgain(session: Session, userAgent = 'device-2'): Promise<Session> {
    return sessionSchema.parse((await login(session.user.email, PASSWORD, userAgent)).json());
  }

  async function statusOfMe(token: string): Promise<number> {
    return (await app.inject({ method: 'GET', url: '/me', headers: bearer(token) })).statusCode;
  }

  async function changePassword(token: string, body: Record<string, unknown>) {
    return app.inject({
      method: 'POST',
      url: '/me/password',
      headers: bearer(token),
      payload: body,
    });
  }

  async function listSessions(token: string) {
    const response = await app.inject({
      method: 'GET',
      url: '/me/sessions',
      headers: bearer(token),
    });
    expect(response.statusCode).toBe(200);
    return activeSessionListSchema.parse(response.json()).items;
  }

  async function revoke(token: string, id: string) {
    return app.inject({ method: 'DELETE', url: `/me/sessions/${id}`, headers: bearer(token) });
  }

  /** The events behind the email about a changed password (#588). */
  async function passwordEvents(userId: string): Promise<unknown[]> {
    const events = await database.db
      .select({ payload: outboxEvents.payload })
      .from(outboxEvents)
      .where(
        and(
          eq(outboxEvents.aggregateId, userId),
          eq(outboxEvents.eventType, 'user.password_changed'),
        ),
      );
    return events.map((event) => event.payload);
  }

  async function sessionIdOf(token: string): Promise<string> {
    const [row] = await database.db
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.tokenHash, hashSessionToken(token)));
    if (row === undefined) throw new Error('No session for this token');
    return row.id;
  }

  describe('signing in or up where somebody already is (#593)', () => {
    const inject = (url: string, token: string, payload: object) =>
      app.inject({ method: 'POST', url, headers: bearer(token), payload });

    it('ends the session the browser had, and only that one', async () => {
      const first = await registered();
      const elsewhere = await signedInAgain(first);
      const credentials = { email: first.user.email, password: PASSWORD };

      const wrong = await inject('/auth/login', first.token, { ...credentials, password: 'wrong' });
      expect(wrong.statusCode).toBe(401);
      expect(await statusOfMe(first.token)).toBe(200);

      const again = sessionSchema.parse(
        (await inject('/auth/login', first.token, credentials)).json(),
      );
      expect(await statusOfMe(first.token)).toBe(401);
      expect(await statusOfMe(elsewhere.token)).toBe(200);
      expect(await statusOfMe(again.token)).toBe(200);
    });

    it('does so for another account, and at sign-up', async () => {
      const someone = await registered();
      const other = await registered();
      const signedIn = sessionSchema.parse(
        (
          await inject('/auth/login', someone.token, {
            email: other.user.email,
            password: PASSWORD,
          })
        ).json(),
      );
      expect(await statusOfMe(someone.token)).toBe(401);
      expect(await statusOfMe(other.token)).toBe(200);

      const signedUp = await inject('/auth/register', signedIn.token, {
        email: `after-${randomUUID()}@example.com`,
        password: PASSWORD,
        firstName: 'Ірина',
        lastName: 'Шевченко',
      });
      expect(signedUp.statusCode).toBe(201);
      expect(await statusOfMe(signedIn.token)).toBe(401);
    });
  });

  describe('POST /me/password', () => {
    it('changes the password, ends every session and returns a new one', async () => {
      const first = await registered();
      const second = await signedInAgain(first);

      const response = await changePassword(first.token, {
        currentPassword: PASSWORD,
        newPassword: NEW_PASSWORD,
      });
      expect(response.statusCode).toBe(200);
      const renewed = sessionSchema.parse(response.json());

      expect(await statusOfMe(first.token)).toBe(401);
      expect(await statusOfMe(second.token)).toBe(401);
      expect(await statusOfMe(renewed.token)).toBe(200);
      expect((await login(first.user.email, PASSWORD)).statusCode).toBe(401);
      expect((await login(first.user.email, NEW_PASSWORD)).statusCode).toBe(200);
      expect(await passwordEvents(first.user.id)).toEqual([
        { userId: first.user.id, change: 'changed' },
      ]);
    });

    it('answers 400 incorrect_password for a wrong current password and changes nothing', async () => {
      const session = await registered();
      const response = await changePassword(session.token, {
        currentPassword: 'not my password',
        newPassword: NEW_PASSWORD,
      });
      expect(response.statusCode).toBe(400);
      expect(validationProblemSchema.parse(response.json()).errors).toEqual([
        {
          in: 'body',
          pointer: '/currentPassword',
          code: 'incorrect_password',
          detail: expect.any(String) as string,
        },
      ]);
      expect(await statusOfMe(session.token)).toBe(200);
      expect((await login(session.user.email, PASSWORD)).statusCode).toBe(200);
      expect(await passwordEvents(session.user.id)).toEqual([]);
    });

    it('answers 400 password_unchanged for the current password again and ends no session', async () => {
      const first = await registered();
      const second = await signedInAgain(first);
      const response = await changePassword(first.token, {
        currentPassword: PASSWORD,
        newPassword: PASSWORD,
      });
      expect(response.statusCode).toBe(400);
      expect(validationProblemSchema.parse(response.json()).errors).toEqual([
        {
          in: 'body',
          pointer: '/newPassword',
          code: 'password_unchanged',
          detail: expect.any(String) as string,
        },
      ]);
      expect(await statusOfMe(first.token)).toBe(200);
      expect(await statusOfMe(second.token)).toBe(200);
    });

    it('reports a wrong current password first, even with the same password twice', async () => {
      const session = await registered();
      const response = await changePassword(session.token, {
        currentPassword: 'not my password',
        newPassword: 'not my password',
      });
      expect(response.statusCode).toBe(400);
      const [error] = validationProblemSchema.parse(response.json()).errors;
      expect(error).toMatchObject({ pointer: '/currentPassword', code: 'incorrect_password' });
    });

    it('rejects a breached new password and changes nothing', async () => {
      hibp.use(hibpRange(['another breached passphrase']));
      const session = await registered();
      const response = await changePassword(session.token, {
        currentPassword: PASSWORD,
        newPassword: 'another breached passphrase',
      });
      expect(response.statusCode).toBe(400);
      const [error] = validationProblemSchema.parse(response.json()).errors;
      expect(error).toMatchObject({ pointer: '/newPassword', code: 'password_breached' });
      expect(await statusOfMe(session.token)).toBe(200);
    });

    it('changes nothing when its last step fails (one transaction)', async () => {
      const first = await registered();
      const second = await signedInAgain(first);
      // The new session for this device is the last write; make it fail.
      const undo = await failInsertsInto(database.pool, 'sessions', 'user_id', first.user.id);
      try {
        const response = await changePassword(first.token, {
          currentPassword: PASSWORD,
          newPassword: NEW_PASSWORD,
        });
        expect(response.statusCode).toBe(500);
      } finally {
        await undo();
      }
      // The password did not change and no session was ended.
      expect(await statusOfMe(first.token)).toBe(200);
      expect(await statusOfMe(second.token)).toBe(200);
      expect((await login(first.user.email, NEW_PASSWORD)).statusCode).toBe(401);
      expect((await login(first.user.email, PASSWORD)).statusCode).toBe(200);
    });

    it('allows five changes an hour, not counting refused ones, each with one email (#613)', async () => {
      let { token, user } = await registered();
      let current = PASSWORD;
      const change = (newPassword: string) =>
        changePassword(token, { currentPassword: current, newPassword });
      // Fails after its slot was taken, so the slot must come back.
      const undo = await failInsertsInto(database.pool, 'sessions', 'user_id', user.id);
      try {
        expect((await change(NEW_PASSWORD)).statusCode).toBe(500);
      } finally {
        await undo();
      }
      for (let made = 0; made < RATE_LIMITS.passwordChangesPerUser.limit; made += 1) {
        const next = current === PASSWORD ? NEW_PASSWORD : PASSWORD;
        const response = await change(next);
        expect(response.statusCode).toBe(200);
        ({ token, user } = sessionSchema.parse(response.json()));
        current = next;
      }
      const refused = await change(current === PASSWORD ? NEW_PASSWORD : PASSWORD);
      expect(refused.statusCode).toBe(429);
      expect(Number(refused.headers['retry-after'])).toBeGreaterThan(3_000);
      expect(await statusOfMe(token)).toBe(200);
      expect((await login(user.email, current)).statusCode).toBe(200);
      expect(await passwordEvents(user.id)).toHaveLength(RATE_LIMITS.passwordChangesPerUser.limit);
    });

    it('requires a session', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/me/password',
        payload: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
      });
      expect(response.statusCode).toBe(401);
    });
  });

  describe('GET /me/sessions', () => {
    it("lists only the user's own active sessions and marks the current one", async () => {
      const first = await registered();
      const second = await signedInAgain(first, 'device-2');
      await registered(); // another user's sessions must not appear
      const expired = await signedInAgain(first, 'device-3');
      await database.db
        .update(sessions)
        .set({ expiresAt: sql`now() - interval '1 second'` })
        .where(eq(sessions.tokenHash, hashSessionToken(expired.token)));

      const items = await listSessions(second.token);
      expect(items.map((item) => item.id).toSorted()).toEqual(
        [await sessionIdOf(first.token), await sessionIdOf(second.token)].toSorted(),
      );
      expect(items.find((item) => item.current)?.id).toBe(await sessionIdOf(second.token));
      expect(items.map((item) => item.userAgent).toSorted()).toEqual(['device-1', 'device-2']);
    });

    it(`lists at most ${String(MAX_LISTED_SESSIONS)}, most recently used first`, async () => {
      const session = await registered();
      const userId = session.user.id;
      const now = Date.now();
      await database.db.insert(sessions).values(
        Array.from({ length: MAX_LISTED_SESSIONS + 5 }, (_unused, index) => ({
          tokenHash: hashSessionToken(newSessionToken()),
          userId,
          expiresAt: new Date(now + 86_400_000),
          lastSeenAt: new Date(now - (index + 1) * 60_000),
        })),
      );
      const items = await listSessions(session.token);
      expect(items).toHaveLength(MAX_LISTED_SESSIONS);
      const seen = items.map((item) => Date.parse(item.lastSeenAt));
      expect(seen).toEqual(seen.toSorted((a, b) => b - a));
    });
  });

  describe('DELETE /me/sessions (#484 Y3)', () => {
    const revokeOthers = (token?: string) =>
      app.inject({
        method: 'DELETE',
        url: '/me/sessions',
        ...(token !== undefined && { headers: bearer(token) }),
      });

    it('ends every other session of the user, more than the list shows too', async () => {
      const alice = await registered();
      const bob = await registered();
      const phone = await signedInAgain(alice);
      await database.db.insert(sessions).values(
        Array.from({ length: MAX_LISTED_SESSIONS + 5 }, () => ({
          tokenHash: hashSessionToken(newSessionToken()),
          userId: alice.user.id,
          expiresAt: new Date(Date.now() + 86_400_000),
          lastSeenAt: new Date(),
        })),
      );

      expect((await revokeOthers(alice.token)).statusCode).toBe(204);

      const left = await database.db
        .select({ id: sessions.id })
        .from(sessions)
        .where(eq(sessions.userId, alice.user.id));
      expect(left).toEqual([{ id: await sessionIdOf(alice.token) }]);
      expect(await statusOfMe(alice.token)).toBe(200);
      expect(await statusOfMe(phone.token)).toBe(401);
      expect(await statusOfMe(bob.token)).toBe(200);
      // Nothing left to end is fine too.
      expect((await revokeOthers(alice.token)).statusCode).toBe(204);
    });

    it('needs a live session', async () => {
      const alice = await registered();
      const ended = await signedInAgain(alice);
      expect((await revoke(alice.token, await sessionIdOf(ended.token))).statusCode).toBe(204);

      expect((await revokeOthers()).statusCode).toBe(401);
      expect((await revokeOthers(ended.token)).statusCode).toBe(401);
      expect(await statusOfMe(alice.token)).toBe(200);
    });
  });

  describe('DELETE /me/sessions/{id}', () => {
    it('signs out another device of the same user', async () => {
      const first = await registered();
      const second = await signedInAgain(first);
      const response = await revoke(first.token, await sessionIdOf(second.token));
      expect(response.statusCode).toBe(204);
      expect(await statusOfMe(second.token)).toBe(401);
      expect(await statusOfMe(first.token)).toBe(200);
    });

    it('can end the current session, like logout', async () => {
      const session = await registered();
      expect((await revoke(session.token, await sessionIdOf(session.token))).statusCode).toBe(204);
      expect(await statusOfMe(session.token)).toBe(401);
    });

    it("answers 404 for another user's session and leaves it alone", async () => {
      const alice = await registered();
      const bob = await registered();
      const response = await revoke(alice.token, await sessionIdOf(bob.token));
      expect(response.statusCode).toBe(404);
      expect(problemDetailsSchema.parse(response.json()).code).toBe('not_found');
      expect(await statusOfMe(bob.token)).toBe(200);
    });

    it('needs a live session: none, or one already ended, can list or end nothing', async () => {
      const alice = await registered();
      const ended = await signedInAgain(alice);
      const aliceSession = await sessionIdOf(alice.token);
      expect((await revoke(alice.token, await sessionIdOf(ended.token))).statusCode).toBe(204);

      const anonymousList = await app.inject({ method: 'GET', url: '/me/sessions' });
      const anonymousRevoke = await app.inject({
        method: 'DELETE',
        url: `/me/sessions/${aliceSession}`,
      });
      const endedList = await app.inject({
        method: 'GET',
        url: '/me/sessions',
        headers: bearer(ended.token),
      });
      const endedRevoke = await revoke(ended.token, aliceSession);

      for (const response of [anonymousList, anonymousRevoke, endedList, endedRevoke]) {
        expect(response.statusCode).toBe(401);
      }
      expect(await statusOfMe(alice.token)).toBe(200);
    });

    it("never lists another user's sessions, nor lets them end one by its listed ID", async () => {
      const alice = await registered();
      const bob = await registered();
      const aliceIds = (await listSessions(alice.token)).map((item) => item.id);
      const bobIds = (await listSessions(bob.token)).map((item) => item.id);

      expect(aliceIds.some((id) => bobIds.includes(id))).toBe(false);
      for (const id of aliceIds) {
        expect((await revoke(bob.token, id)).statusCode).toBe(404);
      }
      expect(await statusOfMe(alice.token)).toBe(200);
      expect((await listSessions(alice.token)).map((item) => item.id)).toEqual(aliceIds);
    });

    it('answers 404 for an unknown session and 400 for a malformed ID', async () => {
      const session = await registered();
      expect((await revoke(session.token, randomUUID())).statusCode).toBe(404);
      const malformed = await revoke(session.token, 'not-a-uuid');
      expect(malformed.statusCode).toBe(400);
      expect(validationProblemSchema.parse(malformed.json()).errors[0]?.pointer).toBe('/id');
    });
  });
});
