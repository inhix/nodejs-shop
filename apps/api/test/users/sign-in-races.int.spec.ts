import { Logger } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { problemDetailsSchema, sessionSchema, validationProblemSchema } from '@shop/contracts';
import type { Role } from '@shop/contracts';
import { eq } from 'drizzle-orm';
import type { SetupServer } from 'msw/node';
import type { PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { parseConfig } from '../../src/config/config.js';
import { hashPassword } from '../../src/users/password.js';
import { hashSessionToken } from '../../src/users/session-policy.js';
import { sessions, users } from '../../src/users/users.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { startHibpMock } from '../support/hibp.js';
import { createTestDatabase, waitForLockWait } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

const PASSWORD = 'correct horse battery staple';
const HOUR_MS = 60 * 60 * 1000;

/**
 * Sign-in and password changes against changes that commit while they run (#91). Each race is
 * made deterministic: the test holds the user's row lock in its own transaction, waits until
 * Postgres reports the request as blocked on it, then commits the competing change.
 */
describe('sign-in races (real Postgres)', () => {
  let database: MigratedDatabase;
  let hibp: SetupServer;
  let app: NestFastifyApplication;
  let counter = 0;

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
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await app.close();
    hibp.close();
    await database.stop();
  });

  async function account(role: Role = 'customer') {
    counter += 1;
    const email = `race${String(counter)}@example.com`;
    const [user] = await database.db
      .insert(users)
      .values({
        email,
        passwordHash: await hashPassword(PASSWORD),
        firstName: 'Race',
        lastName: 'Tester',
        role,
      })
      .returning({ id: users.id });
    if (user === undefined) throw new Error('No user');
    return { id: user.id, email };
  }

  /** A fresh IP per request, so the login limits never interfere. */
  function login(email: string, password = PASSWORD) {
    counter += 1;
    return app.inject({
      method: 'POST',
      url: '/auth/login',
      remoteAddress: `10.9.${String(Math.floor(counter / 250))}.${String(counter % 250)}`,
      payload: { email, password },
    });
  }

  async function sessionsOf(userId: string) {
    return database.db.select().from(sessions).where(eq(sessions.userId, userId));
  }

  /** Holds the user row as another instance's password or role change would. */
  async function lockUser(userId: string): Promise<PoolClient> {
    const other = await database.pool.connect();
    await other.query('BEGIN');
    // FOR NO KEY UPDATE, as a real UPDATE of the row takes: it does not block the KEY SHARE
    // lock a session insert's foreign key takes, so only the service's own lock can wait on it.
    await other.query('SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE', [userId]);
    return other;
  }

  /** Ends the held transaction (a no-op after COMMIT), so a failed test leaves no lock behind. */
  async function release(other: PoolClient): Promise<void> {
    await other.query('ROLLBACK');
    other.release();
  }

  it('refuses a sign-in whose password was changed while it was being checked', async () => {
    const user = await account();
    const other = await lockUser(user.id);
    try {
      const signIn = login(user.email);
      await waitForLockWait(database.pool);
      // Another device changes the password and ends every session, then commits.
      await other.query('UPDATE users SET password_hash = $1 WHERE id = $2', [
        await hashPassword('a completely new passphrase'),
        user.id,
      ]);
      await other.query('DELETE FROM sessions WHERE user_id = $1', [user.id]);
      await other.query('COMMIT');
      expect((await signIn).statusCode).toBe(401);
      expect(await sessionsOf(user.id)).toEqual([]);
    } finally {
      await release(other);
    }
  });

  it('gives a sign-in during a promotion the role and lifetime the user has now', async () => {
    const user = await account('customer');
    const other = await lockUser(user.id);
    try {
      const signIn = login(user.email);
      await waitForLockWait(database.pool);
      await other.query(`UPDATE users SET role = 'staff' WHERE id = $1`, [user.id]);
      await other.query('DELETE FROM sessions WHERE user_id = $1', [user.id]);
      await other.query('COMMIT');
      const response = await signIn;
      expect(response.statusCode).toBe(200);
      expect(sessionSchema.parse(response.json()).user.role).toBe('staff');
      const [session] = await sessionsOf(user.id);
      // Staff: 2 idle hours and a 12-hour cap, not a customer's 30 days without one.
      expect(session?.absoluteExpiresAt).not.toBeNull();
      expect((session?.expiresAt.getTime() ?? 0) - Date.now()).toBeLessThanOrEqual(2 * HOUR_MS);
    } finally {
      await release(other);
    }
  });

  it('lets only one of two simultaneous password changes win', async () => {
    const user = await account();
    const session = sessionSchema.parse((await login(user.email)).json());
    const other = await lockUser(user.id);
    const theirs = await hashPassword('changed on another device');
    try {
      const change = app.inject({
        method: 'POST',
        url: '/me/password',
        headers: { authorization: `Bearer ${session.token}` },
        payload: { currentPassword: PASSWORD, newPassword: 'changed on this device' },
      });
      await waitForLockWait(database.pool);
      await other.query('UPDATE users SET password_hash = $1 WHERE id = $2', [theirs, user.id]);
      await other.query('COMMIT');
      const response = await change;
      expect(response.statusCode).toBe(400);
      expect(validationProblemSchema.parse(response.json()).errors[0]?.code).toBe(
        'incorrect_password',
      );
      const [row] = await database.db
        .select({ passwordHash: users.passwordHash })
        .from(users)
        .where(eq(users.id, user.id));
      expect(row?.passwordHash).toBe(theirs);
    } finally {
      await release(other);
    }
  });

  it('does not change a password for a session that was ended meanwhile (#477 V6)', async () => {
    const user = await account();
    const session = sessionSchema.parse((await login(user.email)).json());
    const other = await lockUser(user.id);
    try {
      const settled = Promise.resolve(
        app.inject({
          method: 'POST',
          url: '/me/password',
          headers: { authorization: `Bearer ${session.token}` },
          payload: { currentPassword: PASSWORD, newPassword: 'the thief picks this one' },
        }),
      );
      await waitForLockWait(database.pool);
      // An admin signs the person out everywhere.
      await other.query('DELETE FROM sessions WHERE user_id = $1', [user.id]);
      await other.query('COMMIT');
      const response = await settled;
      expect(response.statusCode).toBe(401);
      expect(problemDetailsSchema.parse(response.json()).code).toBe('session_expired');
      expect(await sessionsOf(user.id)).toEqual([]);
    } finally {
      await release(other);
    }
    expect((await login(user.email)).statusCode).toBe(200);
  });

  it('signs out a device that was signing in at that moment (#484 Y3)', async () => {
    const user = await account();
    const mine = sessionSchema.parse((await login(user.email)).json());
    const other = await database.pool.connect();
    try {
      await other.query('BEGIN');
      // As a sign-in does: the user's row is held until its session exists.
      await other.query('SELECT id FROM users WHERE id = $1 FOR SHARE', [user.id]);
      const signOut = app.inject({
        method: 'DELETE',
        url: '/me/sessions',
        headers: { authorization: `Bearer ${mine.token}` },
      });
      await waitForLockWait(database.pool);
      await other.query(
        `INSERT INTO sessions (id, token_hash, user_id, expires_at, last_seen_at)
         VALUES (gen_random_uuid(), $1, $2, now() + interval '1 day', now())`,
        [hashSessionToken('B'.repeat(43)), user.id],
      );
      await other.query('COMMIT');
      expect((await signOut).statusCode).toBe(204);
      expect(await sessionsOf(user.id)).toMatchObject([
        { tokenHash: hashSessionToken(mine.token) },
      ]);
    } finally {
      await release(other);
    }
  });

  it('ends a staff session that has no absolute limit', async () => {
    const user = await account('staff');
    const token = 'A'.repeat(43);
    await database.db.insert(sessions).values({
      tokenHash: hashSessionToken(token),
      userId: user.id,
      expiresAt: new Date(Date.now() + 30 * 24 * HOUR_MS),
      absoluteExpiresAt: null,
      lastSeenAt: new Date(),
    });
    const me = await app.inject({
      method: 'GET',
      url: '/me',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(me.statusCode).toBe(401);
    expect(await sessionsOf(user.id)).toEqual([]);
  });

  it('logs sign-ins with the user ID and IP, never the email (#88, D3)', async () => {
    const log = vi.spyOn(Logger.prototype, 'log');
    const user = await account();
    expect((await login(user.email)).statusCode).toBe(200);
    expect((await login(user.email, 'not the right password')).statusCode).toBe(401);
    expect((await login('nobody@example.com')).statusCode).toBe(401);

    const calls = log.mock.calls as unknown as [unknown, unknown][];
    const signIns = calls.filter(
      ([, message]) => message === 'Sign-in succeeded' || message === 'Sign-in failed',
    );
    expect(
      signIns.map(([fields, message]) => [message, (fields as { userId: unknown }).userId]),
    ).toEqual([
      ['Sign-in succeeded', user.id],
      ['Sign-in failed', user.id],
      ['Sign-in failed', null],
    ]);
    for (const [fields] of signIns) {
      expect(fields).toMatchObject({ ip: expect.stringMatching(/^10\.9\./) as unknown });
    }
    expect(JSON.stringify(signIns)).not.toContain('@example.com');
  });

  it('logs sign-ups, password changes and sign-outs the same way (#588)', async () => {
    const log = vi.spyOn(Logger.prototype, 'log');
    const email = 'logged-steps@example.com';
    const remoteAddress = '10.9.200.1';
    const send = (url: string, payload: object, token?: string) =>
      app.inject({
        method: 'POST',
        url,
        remoteAddress,
        payload,
        ...(token !== undefined && { headers: { authorization: `Bearer ${token}` } }),
      });

    const signedUp = sessionSchema.parse(
      (
        await send('/auth/register', {
          email,
          password: PASSWORD,
          firstName: 'Ірина',
          lastName: 'Шевченко',
        })
      ).json(),
    );
    const newPassword = 'a different long passphrase';
    const wrong = { currentPassword: 'not my password', newPassword };
    expect((await send('/me/password', wrong, signedUp.token)).statusCode).toBe(400);
    const right = { currentPassword: PASSWORD, newPassword };
    const changed = sessionSchema.parse((await send('/me/password', right, signedUp.token)).json());
    expect((await send('/auth/logout', {}, changed.token)).statusCode).toBe(204);

    const calls = log.mock.calls as unknown as [unknown, unknown][];
    const ours = calls.filter(([fields]) => (fields as { ip?: unknown }).ip === remoteAddress);
    const fields = { userId: signedUp.user.id, ip: remoteAddress };
    expect(ours.map(([logged, message]) => [message, logged])).toEqual([
      ['Account created', fields],
      ['Password change refused: wrong current password', fields],
      ['Password changed', fields],
      ['Signed out', fields],
    ]);
  });
});
