import { Logger } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  currentUserSchema,
  problemDetailsSchema,
  recoveryCodesSchema,
  secondFactorConfirmedSchema,
  secondFactorSetupSchema,
  secondFactorStatusSchema,
  sessionSchema,
  validationProblemSchema,
} from '@shop/contracts';
import type { Role } from '@shop/contracts';
import { createOpenApiDocument } from '@shop/contracts/openapi';
import { and, eq } from 'drizzle-orm';
import type { SetupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { parseConfig } from '../../src/config/config.js';
import { auditLog } from '../../src/platform/audit/audit.schema.js';
import { outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { hashPassword } from '../../src/users/password.js';
import { hashSessionToken } from '../../src/users/session-policy.js';
import { totpCode, totpStep } from '../../src/users/totp.js';
import {
  secondFactorRecoveryCodes,
  secondFactors,
  sessions,
  users,
} from '../../src/users/users.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { startHibpMock } from '../support/hibp.js';
import { createTestDatabase, waitForLockWait } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

const PASSWORD = 'correct horse battery staple';
const STAFF_ROUTE = '/admin/orders';
const WRONG_CODE = 'ABCD-EFGH-IJKL-MNOP';
const OLD_KEY = Buffer.alloc(32, 1).toString('base64');
const NEW_KEY = Buffer.alloc(32, 2).toString('base64');

interface Account {
  readonly id: string;
  readonly email: string;
}

interface Enrolled extends Account {
  /** A session that passed the second factor. */
  readonly token: string;
  readonly secret: Buffer;
  readonly recoveryCodes: readonly string[];
}

/** Reads back what apps read: the secret as base32. */
function fromBase32(text: string): Buffer {
  const bits = Array.from(text)
    .map((letter) =>
      'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(letter).toString(2).padStart(5, '0'),
    )
    .join('');
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)));
}

function codeNow(secret: Buffer): string {
  return totpCode(secret, totpStep(new Date()));
}

/** Redis is unreachable throughout, so the attempt limit is also shown to hold without it. */
describe('second factor of staff (real Postgres)', () => {
  let database: MigratedDatabase;
  let hibp: SetupServer;
  let app: NestFastifyApplication;
  let passwordHash: string;
  let counter = 0;

  async function startApp(env: Record<string, string> = {}): Promise<NestFastifyApplication> {
    const instance = await createApp(
      parseConfig({
        ...UNUSED_STORAGE,
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        TRUST_PROXY: '127.0.0.1',
        DATABASE_URL: database.url,
        REDIS_URL: 'redis://127.0.0.1:1',
        ...env,
      }),
    );
    await instance.init();
    await instance.getHttpAdapter().getInstance().ready();
    return instance;
  }

  beforeAll(async () => {
    database = await createTestDatabase();
    hibp = startHibpMock();
    app = await startApp();
    passwordHash = await hashPassword(PASSWORD);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await app.close();
    hibp.close();
    await database.stop();
  });

  async function account(role: Role = 'staff'): Promise<Account> {
    counter += 1;
    const email = `factor${String(counter)}@example.com`;
    const [user] = await database.db
      .insert(users)
      .values({
        email,
        passwordHash,
        firstName: 'Test',
        lastName: 'User',
        role,
        emailVerifiedAt: new Date(),
      })
      .returning({ id: users.id });
    if (user === undefined) throw new Error('No user inserted');
    return { id: user.id, email };
  }

  function post(url: string, token: string, payload: object, target = app) {
    return target.inject({
      method: 'POST',
      url,
      headers: { authorization: `Bearer ${token}`, 'x-request-id': 'req-factor' },
      payload,
    });
  }

  function get(url: string, token: string, target = app) {
    return target.inject({ url, headers: { authorization: `Bearer ${token}` } });
  }

  async function signIn({ email }: Account, password = PASSWORD): Promise<string> {
    counter += 1;
    const response = await app.inject({
      method: 'POST',
      url: '/auth/login',
      // A fresh IP each time, so the sign-in limits never interfere.
      headers: { 'x-forwarded-for': `10.1.${String(counter >> 8)}.${String(counter & 255)}` },
      payload: { email, password },
    });
    return sessionSchema.parse(response.json()).token;
  }

  async function start(token: string, target = app): Promise<Buffer> {
    const response = await post('/me/second-factor', token, { currentPassword: PASSWORD }, target);
    expect(response.statusCode).toBe(200);
    return fromBase32(secondFactorSetupSchema.parse(response.json()).secret);
  }

  /** A test cannot wait 30 seconds for the next code: lets the current one be used again. */
  async function forgetUsedStep(userId: string): Promise<void> {
    await database.db
      .update(secondFactors)
      .set({ lastUsedStep: 0 })
      .where(eq(secondFactors.userId, userId));
  }

  async function enrolled(role: Role = 'staff', target = app): Promise<Enrolled> {
    const user = await account(role);
    const token = await signIn(user);
    const secret = await start(token, target);
    const response = await post(
      '/me/second-factor/confirm',
      token,
      { code: codeNow(secret) },
      target,
    );
    expect(response.statusCode).toBe(200);
    const { session, recoveryCodes } = secondFactorConfirmedSchema.parse(response.json());
    await forgetUsedStep(user.id);
    return { ...user, token: session.token, secret, recoveryCodes };
  }

  async function stateOf(token: string): Promise<string> {
    return currentUserSchema.parse((await get('/me', token)).json()).secondFactor;
  }

  /** The recorded changes; each must also have written the event behind its email (#473). */
  async function auditActions(userId: string): Promise<string[]> {
    const rows = await database.db.select().from(auditLog).where(eq(auditLog.entityId, userId));
    const actions = rows.map((row) => row.action);
    const events = await database.db
      .select()
      .from(outboxEvents)
      .where(
        and(
          eq(outboxEvents.aggregateId, userId),
          eq(outboxEvents.eventType, 'user.second_factor_changed'),
        ),
      )
      .orderBy(outboxEvents.id);
    expect(events.map((event) => event.payload)).toEqual(
      actions
        .filter((action) => action.startsWith('second_factor.'))
        .map((action) => ({ userId, change: action.replace('second_factor.', '') })),
    );
    return actions;
  }

  async function limitEvents(userId: string): Promise<unknown[]> {
    const events = await database.db
      .select({ payload: outboxEvents.payload })
      .from(outboxEvents)
      .where(
        and(
          eq(outboxEvents.aggregateId, userId),
          eq(outboxEvents.eventType, 'user.second_factor_limit_reached'),
        ),
      );
    return events.map((event) => event.payload);
  }

  function codeOf(response: { json: () => unknown }): string | undefined {
    return problemDetailsSchema.parse(response.json()).code;
  }

  function expectIncorrectCode(response: { statusCode: number; json: () => unknown }): void {
    expect(response.statusCode).toBe(400);
    expect(validationProblemSchema.parse(response.json()).errors).toMatchObject([
      { pointer: '/code', code: 'incorrect_code' },
    ]);
  }

  describe('an account without one', () => {
    it('is refused on every staff route until it is set up', async () => {
      vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const token = await signIn(await account('admin'));
      const routes = Object.entries(createOpenApiDocument().paths ?? {})
        .filter(([path]) => path.startsWith('/admin/'))
        .flatMap(([path, methods]) =>
          Object.keys(methods).map((method) => ({ method: method.toUpperCase(), path })),
        );
      expect(routes.length).toBeGreaterThan(40);
      const opened: string[] = [];
      for (const { method, path } of routes) {
        const response = await app.inject({
          method: method as 'GET',
          url: path.replaceAll(/\{\w+\}/g, '01890000-0000-7000-8000-000000000000'),
          headers: { authorization: `Bearer ${token}` },
        });
        const code = response.statusCode === 403 ? codeOf(response) : String(response.statusCode);
        if (code !== 'second_factor_setup_required')
          opened.push(`${method} ${path}: ${code ?? ''}`);
      }
      expect(opened).toEqual([]);
    });

    it('still shops, and customers are never asked for one', async () => {
      const staff = await signIn(await account());
      expect(await stateOf(staff)).toBe('setup_required');
      expect((await get('/me/orders', staff)).statusCode).toBe(200);
      expect(await stateOf(await signIn(await account('customer')))).toBe('off');
    });
  });

  describe('setting it up', () => {
    it('needs a confirmed code before anything changes', async () => {
      const user = await account();
      const token = await signIn(user);
      await start(token);
      expectIncorrectCode(await post('/me/second-factor/confirm', token, { code: WRONG_CODE }));
      expect(await stateOf(token)).toBe('setup_required');
      const refused = await get(STAFF_ROUTE, token);
      expect([refused.statusCode, codeOf(refused)]).toEqual([403, 'second_factor_setup_required']);
      expect(await auditActions(user.id)).toEqual([]);
    });

    it('ends every other session and returns one that passed it', async () => {
      const user = await account();
      const [token, other] = [await signIn(user), await signIn(user)];
      const secret = await start(token);
      const response = await post('/me/second-factor/confirm', token, { code: codeNow(secret) });
      const { session } = secondFactorConfirmedSchema.parse(response.json());

      expect((await get('/me', token)).statusCode).toBe(401);
      expect((await get('/me', other)).statusCode).toBe(401);
      expect(await stateOf(session.token)).toBe('verified');
      expect((await get(STAFF_ROUTE, session.token)).statusCode).toBe(200);
      expect(await auditActions(user.id)).toEqual(['second_factor.enabled']);
    });

    it('stores the secret encrypted and the recovery codes hashed', async () => {
      const user = await enrolled();
      const [factor] = await database.db
        .select()
        .from(secondFactors)
        .where(eq(secondFactors.userId, user.id));
      const codes = await database.db
        .select()
        .from(secondFactorRecoveryCodes)
        .where(eq(secondFactorRecoveryCodes.secondFactorId, factor?.id ?? ''));
      expect(factor?.secretSealed).toMatch(/^v2\./);
      expect(factor?.secretSealed).not.toContain(user.secret.toString('base64url'));
      expect(factor?.pendingSecretSealed).toBeNull();
      expect(codes).toHaveLength(10);
      for (const { codeHash } of codes) expect(codeHash).toMatch(/^[0-9a-f]{64}$/);
    });

    it('needs the right password', async () => {
      const user = await account();
      const response = await post('/me/second-factor', await signIn(user), {
        currentPassword: 'not my password',
      });
      expect(response.statusCode).toBe(400);
      expect(validationProblemSchema.parse(response.json()).errors[0]?.code).toBe(
        'incorrect_password',
      );
    });

    it('refuses customers and guests', async () => {
      const token = await signIn(await account('customer'));
      const body = { currentPassword: PASSWORD };
      const refused = await post('/me/second-factor', token, body);
      expect([refused.statusCode, codeOf(refused)]).toEqual([403, 'forbidden']);
      const confirm = await post('/me/second-factor/confirm', token, { code: '123456' });
      expect(confirm.statusCode).toBe(403);
      for (const url of ['', '/confirm', '/verify', '/recovery-codes']) {
        const guest = await app.inject({
          method: 'POST',
          url: `/me/second-factor${url}`,
          payload: url === '' ? body : { code: '123456' },
        });
        expect(guest.statusCode).toBe(401);
      }
    });

    it('answers 409 when nothing was started or there is no second factor', async () => {
      const token = await signIn(await account());
      const code = { code: '123456' };
      const answers = await Promise.all([
        post('/me/second-factor/confirm', token, code),
        post('/me/second-factor/verify', token, code),
        post('/me/second-factor/recovery-codes', token, code),
      ]);
      expect(answers.map((answer) => [answer.statusCode, codeOf(answer)])).toEqual([
        [409, 'second_factor_not_started'],
        [409, 'second_factor_off'],
        [409, 'second_factor_off'],
      ]);
    });

    it('replaces the app only from a session that passed the current one', async () => {
      const user = await enrolled();
      const passwordOnly = await signIn(user);
      for (const [url, body] of [
        ['/me/second-factor', { currentPassword: PASSWORD }],
        ['/me/second-factor/confirm', { code: codeNow(user.secret) }],
      ] as const) {
        const refused = await post(url, passwordOnly, body);
        expect([refused.statusCode, codeOf(refused)]).toEqual([403, 'second_factor_required']);
      }

      const secret = await start(user.token);
      // The old app works until the new one is confirmed.
      const verified = await post('/me/second-factor/verify', passwordOnly, {
        code: codeNow(user.secret),
      });
      expect(verified.statusCode).toBe(200);
      const replaced = await post('/me/second-factor/confirm', user.token, {
        code: codeNow(secret),
      });
      expect(replaced.statusCode).toBe(200);
      await forgetUsedStep(user.id);
      const token = await signIn(user);
      expectIncorrectCode(
        await post('/me/second-factor/verify', token, { code: codeNow(user.secret) }),
      );
      expectIncorrectCode(
        await post('/me/second-factor/verify', token, { code: user.recoveryCodes[0] ?? '' }),
      );
      const accepted = await post('/me/second-factor/verify', token, { code: codeNow(secret) });
      expect(accepted.statusCode).toBe(200);
      expect(await auditActions(user.id)).toEqual([
        'second_factor.enabled',
        'second_factor.replaced',
      ]);
    });
  });

  describe('signing in', () => {
    it('refuses staff routes after the password alone, and only those', async () => {
      const user = await enrolled();
      const token = await signIn(user);
      expect(await stateOf(token)).toBe('required');
      const refused = await get(STAFF_ROUTE, token);
      expect([refused.statusCode, codeOf(refused)]).toEqual([403, 'second_factor_required']);
      // Shopping in the storefront goes on as before.
      expect((await get('/me/orders', token)).statusCode).toBe(200);
    });

    it('replaces the session with a staff session once the code is right', async () => {
      const user = await enrolled();
      const token = await signIn(user);
      const response = await post('/me/second-factor/verify', token, {
        code: ` ${codeNow(user.secret).slice(0, 3)} ${codeNow(user.secret).slice(3)} `,
      });
      expect(response.statusCode).toBe(200);
      const session = sessionSchema.parse(response.json());
      expect(session.token).not.toBe(token);
      expect((await get('/me', token)).statusCode).toBe(401);
      expect((await get(STAFF_ROUTE, session.token)).statusCode).toBe(200);
      const me = currentUserSchema.parse((await get('/me', session.token)).json());
      expect(me.secondFactor).toBe('verified');
      const hours = (Date.parse(me.session.absoluteExpiresAt ?? '') - Date.now()) / 3_600_000;
      expect(hours).toBeGreaterThan(11.9);
      expect(hours).toBeLessThanOrEqual(12);
      // The other device stays signed in.
      expect(await stateOf(user.token)).toBe('verified');
    });

    it('accepts a code once', async () => {
      const user = await enrolled();
      const code = codeNow(user.secret);
      const [first, second] = [await signIn(user), await signIn(user)];
      expect((await post('/me/second-factor/verify', first, { code })).statusCode).toBe(200);
      expectIncorrectCode(await post('/me/second-factor/verify', second, { code }));
      expect(await stateOf(second)).toBe('required');
    });

    it.each(['app', 'recovery'] as const)(
      'lets only one of two simultaneous uses of one %s code through',
      async (kind) => {
        const user = await enrolled();
        const code = kind === 'app' ? codeNow(user.secret) : (user.recoveryCodes[0] ?? '');
        const tokens = [await signIn(user), await signIn(user)];
        // Both wait behind this lock, so they really run at the same time.
        const other = await database.pool.connect();
        try {
          await other.query('BEGIN');
          await other.query('SELECT id FROM second_factors WHERE user_id = $1 FOR UPDATE', [
            user.id,
          ]);
          const attempts = tokens.map((token) => post('/me/second-factor/verify', token, { code }));
          const settled = Promise.all(attempts);
          await waitForLockWait(database.pool, 2);
          await other.query('COMMIT');
          expect((await settled).map((response) => response.statusCode).sort()).toEqual([200, 400]);
        } finally {
          await other.query('ROLLBACK');
          other.release();
        }
      },
    );

    it('accepts each recovery code once, and records it', async () => {
      const user = await enrolled();
      const code = user.recoveryCodes[3] ?? '';
      const [first, second] = [await signIn(user), await signIn(user)];
      const response = await post('/me/second-factor/verify', first, {
        code: code.toLowerCase().replaceAll('-', ' '),
      });
      expect(response.statusCode).toBe(200);
      expectIncorrectCode(await post('/me/second-factor/verify', second, { code }));
      expect(await auditActions(user.id)).toEqual([
        'second_factor.enabled',
        'second_factor.recovery_code_used',
      ]);
    });

    it("refuses another person's codes", async () => {
      const [user, colleague] = [await enrolled(), await enrolled()];
      const token = await signIn(user);
      for (const code of [codeNow(colleague.secret), colleague.recoveryCodes[0] ?? '']) {
        expectIncorrectCode(await post('/me/second-factor/verify', token, { code }));
      }
    });

    it('stops after 5 wrong codes, also for the right one and from a new session', async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      const user = await enrolled();
      const token = await signIn(user);
      for (let attempt = 0; attempt < 5; attempt += 1) {
        expectIncorrectCode(await post('/me/second-factor/verify', token, { code: WRONG_CODE }));
      }
      const refused = await post('/me/second-factor/verify', await signIn(user), {
        code: codeNow(user.secret),
      });
      expect([refused.statusCode, codeOf(refused)]).toEqual([429, 'rate_limited']);
      expect(Number(refused.headers['retry-after'])).toBeGreaterThan(800);
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'second_factor_failures', userId: user.id }),
        expect.any(String),
      );
      // Each wrong code is in the log, never the code itself (#588).
      const wrong = (log.mock.calls as unknown as [unknown, unknown][]).filter(
        ([, message]) => message === 'Second factor code refused',
      );
      expect(wrong).toHaveLength(5);
      expect(wrong[0]?.[0]).toEqual({ userId: user.id, ip: '127.0.0.1' });
      // One alert for the shop, whatever is tried until the window ends; the ID only (#477 V5).
      await post('/me/second-factor/verify', token, { code: WRONG_CODE });
      expect(await limitEvents(user.id)).toEqual([{ userId: user.id }]);
      // The sessions that passed it earlier keep working.
      expect((await get(STAFF_ROUTE, user.token)).statusCode).toBe(200);
    });

    it('tells nobody about 4 wrong codes, or about right ones after them (#477 V5)', async () => {
      const user = await enrolled();
      const token = await signIn(user);
      for (let attempt = 0; attempt < 4; attempt += 1) {
        expectIncorrectCode(await post('/me/second-factor/verify', token, { code: WRONG_CODE }));
      }
      const passed = await post('/me/second-factor/verify', token, { code: codeNow(user.secret) });
      expect(passed.statusCode).toBe(200);
      expect(await limitEvents(user.id)).toEqual([]);
    });

    it('does not count right codes towards the limit', async () => {
      const user = await enrolled();
      for (let attempt = 0; attempt < 6; attempt += 1) {
        const token = await signIn(user);
        const response = await post('/me/second-factor/verify', token, {
          code: codeNow(user.secret),
        });
        expect(response.statusCode).toBe(200);
        await forgetUsedStep(user.id);
      }
    });

    it('gives no session when an admin resets the account during the check', async () => {
      const user = await enrolled();
      const token = await signIn(user);
      const other = await database.pool.connect();
      try {
        await other.query('BEGIN');
        await other.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [user.id]);
        const attempt = post('/me/second-factor/verify', token, { code: codeNow(user.secret) });
        const settled = Promise.resolve(attempt);
        await waitForLockWait(database.pool);
        await other.query('DELETE FROM sessions WHERE user_id = $1', [user.id]);
        await other.query('COMMIT');
        const response = await settled;
        expect([response.statusCode, codeOf(response)]).toEqual([401, 'session_expired']);
        expect(
          await database.db.select().from(sessions).where(eq(sessions.userId, user.id)),
        ).toEqual([]);
      } finally {
        await other.query('ROLLBACK');
        other.release();
      }
    });
  });

  it('keeps a session verified, and its end, when its password changes', async () => {
    const user = await enrolled();
    const { db } = database;
    const ofUser = eq(sessions.userId, user.id);
    // Late in the day: an hour of the 12 is left.
    const limit = new Date(Date.now() + 3_600_000);
    await db.update(sessions).set({ expiresAt: limit, absoluteExpiresAt: limit }).where(ofUser);
    const response = await post('/me/password', user.token, {
      currentPassword: PASSWORD,
      newPassword: 'a completely new passphrase',
    });
    expect(response.statusCode).toBe(200);
    expect(await stateOf(sessionSchema.parse(response.json()).token)).toBe('verified');
    // Only a code gives a verified session more time, never the password (#575).
    const [created] = await db.select().from(sessions).where(ofUser);
    expect(created?.absoluteExpiresAt?.getTime()).toBe(limit.getTime());
  });

  it('needs the code to change the password or end sessions (#593)', async () => {
    const user = await enrolled();
    const token = await signIn(user);
    const end = (url: string, by: string) =>
      app.inject({ method: 'DELETE', url, headers: { authorization: `Bearer ${by}` } });
    const [other] = await database.db
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.tokenHash, hashSessionToken(user.token)));
    const change = { currentPassword: PASSWORD, newPassword: 'a completely new passphrase' };

    const refused = [
      await post('/me/password', token, change),
      await end('/me/sessions', token),
      await end(`/me/sessions/${other?.id ?? ''}`, token),
    ];
    expect(refused.map((answer) => [answer.statusCode, codeOf(answer)])).toEqual(
      refused.map(() => [403, 'second_factor_required']),
    );
    expect(await stateOf(user.token)).toBe('verified');

    const verified = sessionSchema.parse(
      (await post('/me/second-factor/verify', token, { code: codeNow(user.secret) })).json(),
    ).token;
    expect((await end('/me/sessions', verified)).statusCode).toBe(204);
    expect((await get('/me', user.token)).statusCode).toBe(401);
    expect((await post('/me/password', verified, change)).statusCode).toBe(200);
  });

  it('lets staff without a second factor yet change their password', async () => {
    const token = await signIn(await account());
    const change = { currentPassword: PASSWORD, newPassword: 'a completely new passphrase' };
    expect((await post('/me/password', token, change)).statusCode).toBe(200);
  });

  it.each([
    ['new recovery codes', '/me/second-factor/recovery-codes'],
    ['a new set-up', '/me/second-factor'],
    ['a confirmed set-up', '/me/second-factor/confirm'],
  ])('gives %s to no session that ends during the request (#484 TY1, TY2)', async (_name, url) => {
    const user = await enrolled();
    // The confirmed set-up replaces a lost phone: a secret of its own, waiting for its first code.
    const pending = url.endsWith('confirm') ? await start(user.token) : undefined;
    const stored = async () => ({
      factor: await database.db
        .select()
        .from(secondFactors)
        .where(eq(secondFactors.userId, user.id)),
      actions: await auditActions(user.id),
    });
    const before = await stored();
    const other = await database.pool.connect();
    try {
      await other.query('BEGIN');
      await other.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [user.id]);
      const payload = url.endsWith('second-factor')
        ? { currentPassword: PASSWORD }
        : { code: codeNow(pending ?? user.secret) };
      const settled = Promise.resolve(post(url, user.token, payload));
      await waitForLockWait(database.pool);
      await other.query('DELETE FROM sessions WHERE user_id = $1', [user.id]);
      await other.query('COMMIT');
      const response = await settled;
      expect([response.statusCode, codeOf(response)]).toEqual([401, 'session_expired']);
      expect(await stored()).toEqual(before);
    } finally {
      await other.query('ROLLBACK');
      other.release();
    }
  });

  describe('new recovery codes', () => {
    it('replaces the old ones for a code from the app', async () => {
      const user = await enrolled();
      const response = await post('/me/second-factor/recovery-codes', user.token, {
        code: codeNow(user.secret),
      });
      expect(response.statusCode).toBe(200);
      const { recoveryCodes } = recoveryCodesSchema.parse(response.json());
      const token = await signIn(user);
      expectIncorrectCode(
        await post('/me/second-factor/verify', token, { code: user.recoveryCodes[0] ?? '' }),
      );
      const accepted = await post('/me/second-factor/verify', token, {
        code: recoveryCodes[0] ?? '',
      });
      expect(accepted.statusCode).toBe(200);
      expect(await auditActions(user.id)).toContain('second_factor.recovery_codes_replaced');
    });

    it('refuses a recovery code, and a session that has not passed the second factor', async () => {
      const user = await enrolled();
      expectIncorrectCode(
        await post('/me/second-factor/recovery-codes', user.token, {
          code: user.recoveryCodes[0] ?? '',
        }),
      );
      const refused = await post('/me/second-factor/recovery-codes', await signIn(user), {
        code: codeNow(user.secret),
      });
      expect([refused.statusCode, codeOf(refused)]).toEqual([403, 'second_factor_required']);
    });
  });

  describe('its status', () => {
    const status = (token: string) => get('/me/second-factor', token);

    it('counts one’s own unused recovery codes, and shows no code', async () => {
      const [user] = [await enrolled(), await enrolled()];
      const left = async (token: string) =>
        secondFactorStatusSchema.parse((await status(token)).json()).recoveryCodesLeft;
      expect(await left(user.token)).toBe(10);

      const code = user.recoveryCodes[0] ?? '';
      const entered = await post('/me/second-factor/verify', user.token, { code });
      const { token } = sessionSchema.parse(entered.json());
      expect((await status(token)).json()).toEqual({ recoveryCodesLeft: 9 });

      await post('/me/second-factor/recovery-codes', token, { code: codeNow(user.secret) });
      expect(await left(token)).toBe(10);
    });

    it('refuses a session that has not passed it, and an account without one', async () => {
      vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const answers = [
        await status(await signIn(await enrolled())),
        await status(await signIn(await account())),
        await status(await signIn(await account('customer'))),
      ];
      expect(answers.map((answer) => [answer.statusCode, codeOf(answer)])).toEqual([
        [403, 'second_factor_required'],
        [409, 'second_factor_off'],
        [409, 'second_factor_off'],
      ]);
      expect((await app.inject({ url: '/me/second-factor' })).statusCode).toBe(401);
    });
  });

  describe('reset by an admin', () => {
    function reset(token: string, userId: string) {
      return app.inject({
        method: 'DELETE',
        url: `/admin/users/${userId}/second-factor`,
        headers: { authorization: `Bearer ${token}`, 'x-request-id': 'req-reset' },
      });
    }

    it('removes it, signs the person out and records who did it', async () => {
      const [admin, user] = [await enrolled('admin'), await enrolled()];
      expect((await reset(admin.token, user.id)).statusCode).toBe(204);
      expect((await get('/me', user.token)).statusCode).toBe(401);
      // The old password is over, so nobody who knows it can set up a phone of their own (#575).
      const old = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email: user.email, password: PASSWORD },
      });
      expect([old.statusCode, codeOf(old)]).toEqual([401, 'invalid_credentials']);
      // As after the emailed link.
      await database.db.update(users).set({ passwordHash }).where(eq(users.id, user.id));
      expect(await stateOf(await signIn(user))).toBe('setup_required');
      const rows = await database.db.select().from(auditLog).where(eq(auditLog.entityId, user.id));
      expect(rows.at(-1)).toMatchObject({
        action: 'second_factor.reset',
        actorId: admin.id,
        requestId: 'req-reset',
      });
      const recorded = (await auditActions(user.id)).length;
      // Again: nothing left to remove, nothing recorded, nobody signed out.
      const token = await signIn(user);
      expect((await reset(admin.token, user.id)).statusCode).toBe(204);
      expect(await stateOf(token)).toBe('setup_required');
      expect(await auditActions(user.id)).toHaveLength(recorded);
    });

    it('refuses staff, an admin who has not passed theirs, one’s own and unknown users', async () => {
      vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const [admin, staff, user] = [await enrolled('admin'), await enrolled(), await enrolled()];
      const answers = [
        await reset(staff.token, user.id),
        await reset(await signIn(admin), user.id),
        await reset(admin.token, admin.id),
        await reset(admin.token, '01890000-0000-7000-8000-000000000000'),
      ];
      expect(answers.map((answer) => [answer.statusCode, codeOf(answer)])).toEqual([
        [403, 'forbidden'],
        [403, 'second_factor_required'],
        [403, 'own_second_factor'],
        [404, 'not_found'],
      ]);
      expect(await stateOf(user.token)).toBe('verified');
    });

    it('goes away when the person becomes a customer', async () => {
      const [admin, user] = [await enrolled('admin'), await enrolled()];
      const response = await app.inject({
        method: 'PUT',
        url: `/admin/users/${user.id}/role`,
        headers: { authorization: `Bearer ${admin.token}` },
        payload: { role: 'customer' },
      });
      expect(response.statusCode).toBe(200);
      expect(await stateOf(await signIn(user))).toBe('off');
      const [change] = await database.db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.entityId, user.id), eq(auditLog.action, 'user.role_changed')));
      expect(change?.changes).toEqual({
        role: { from: 'staff', to: 'customer' },
        secondFactor: { from: true, to: false },
      });
    });
  });

  describe('without the key that encrypted the secret (#477 V7)', () => {
    let rotated: NestFastifyApplication;
    beforeAll(async () => {
      rotated = await startApp({ SECOND_FACTOR_KEY: NEW_KEY });
    });
    afterAll(() => rotated.close());

    const verify = async (user: Enrolled, code: string) =>
      post('/me/second-factor/verify', await signIn(user), { code }, rotated);

    it('still takes a recovery code, once, and refuses a wrong one', async () => {
      const user = await enrolled();
      const code = user.recoveryCodes[0] ?? '';
      expect((await verify(user, code)).statusCode).toBe(200);
      expectIncorrectCode(await verify(user, code));
      expectIncorrectCode(await verify(user, 'ABCD-EFGH-IJKL-MNOP'));
    });

    it('calls a code from the app our fault, not a wrong code', async () => {
      const user = await enrolled();
      expect((await verify(user, codeNow(user.secret))).statusCode).toBe(500);
    });
  });

  it('moves the secret to a new key as codes are entered', async () => {
    const [before, during, after] = await Promise.all([
      startApp({ SECOND_FACTOR_KEY: OLD_KEY }),
      startApp({ SECOND_FACTOR_KEY: NEW_KEY, SECOND_FACTOR_KEY_PREVIOUS: OLD_KEY }),
      startApp({ SECOND_FACTOR_KEY: NEW_KEY }),
    ]);
    try {
      const user = await enrolled('staff', before);
      for (const target of [during, after]) {
        const token = await signIn(user);
        const code = codeNow(user.secret);
        const response = await post('/me/second-factor/verify', token, { code }, target);
        expect(response.statusCode).toBe(200);
        await forgetUsedStep(user.id);
      }
    } finally {
      await Promise.all([before.close(), during.close(), after.close()]);
    }
  });
});
