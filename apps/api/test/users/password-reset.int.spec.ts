import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { problemDetailsSchema, sessionSchema, validationProblemSchema } from '@shop/contracts';
import type { Locale } from '@shop/contracts';
import { RedisContainer } from '@testcontainers/redis';
import type { StartedRedisContainer } from '@testcontainers/redis';
import { and, eq, sql } from 'drizzle-orm';
import type { SetupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { parseConfig } from '../../src/config/config.js';
import { RATE_LIMITS } from '../../src/http/rate-limit/policies.js';
import type { EmailMessage, EmailSender } from '../../src/notifications/email-sender.js';
import { EmailService } from '../../src/notifications/email.service.js';
import { PasswordResetEmailJob } from '../../src/notifications/password-reset-email.job.js';
import type { EventEnvelope } from '../../src/platform/outbox/outbox-event.js';
import { outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { REDIS_CLIENT } from '../../src/redis/redis.module.js';
import type { RedisClient } from '../../src/redis/redis.module.js';
import { EmailVerificationService } from '../../src/users/email-verification.service.js';
import { PasswordResetService } from '../../src/users/password-reset.service.js';
import { SESSION_STORE } from '../../src/users/session.store.js';
import type { SessionStore } from '../../src/users/session.store.js';
import { sessions, users } from '../../src/users/users.schema.js';
import { TEST_FRAMES } from '../support/email-frame.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { hibpRange, startHibpMock } from '../support/hibp.js';
import { composeImage } from '../support/images.js';
import { startMigratedDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

const STOREFRONT = 'https://shop.example.ua';
const PASSWORD = 'correct horse battery staple 42';
const NEW_PASSWORD = 'a brand new long passphrase';
const EVENT = 'user.password_reset_requested';

class FakeSender implements EmailSender {
  readonly sent: EmailMessage[] = [];
  send(message: EmailMessage): Promise<{ messageId: string }> {
    this.sent.push(message);
    return Promise.resolve({ messageId: `msg-${String(this.sent.length)}` });
  }
}

describe('password reset (real Postgres and Redis, HIBP mocked)', () => {
  let database: MigratedDatabase;
  let redis: StartedRedisContainer;
  let hibp: SetupServer;
  let app: NestFastifyApplication;
  let sender: FakeSender;
  let job: PasswordResetEmailJob;
  let ipCounter = 0;

  beforeAll(async () => {
    [database, redis] = await Promise.all([
      startMigratedDatabase(),
      new RedisContainer(composeImage('redis')).start(),
    ]);
    hibp = startHibpMock();
    app = await createApp(
      parseConfig({
        ...UNUSED_STORAGE,
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        DATABASE_URL: database.url,
        REDIS_URL: redis.getConnectionUrl(),
      }),
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  beforeEach(() => {
    sender = new FakeSender();
    job = new PasswordResetEmailJob(
      new EmailService(
        database.db,
        sender,
        {
          from: { address: 'no-reply@shop.example.ua', name: null },
          shopName: 'Магазин',
          replyTo: 'help@shop.example.ua',
          storefrontUrl: STOREFRONT,
          staffAlertEmail: null,
        },
        TEST_FRAMES,
      ),
      app.get(PasswordResetService),
    );
  });

  afterEach(() => {
    hibp.resetHandlers();
  });

  afterAll(async () => {
    await app.close();
    hibp.close();
    await Promise.all([database.stop(), redis.stop()]);
  });

  /** A fresh client IP per call, so the per-IP limit is only reached where a test means to. */
  function nextIp(): string {
    ipCounter += 1;
    return `10.8.${String(Math.floor(ipCounter / 250))}.${String(ipCounter % 250)}`;
  }

  async function register(
    locale: Locale = 'uk',
  ): Promise<{ id: string; email: string; token: string }> {
    const email = `user-${randomUUID()}@example.com`;
    const response = await app.inject({
      method: 'POST',
      url: '/auth/register',
      remoteAddress: nextIp(),
      headers: { 'user-agent': 'vitest' },
      payload: { email, password: PASSWORD, firstName: 'Олена', lastName: 'Коваль', locale },
    });
    const session = sessionSchema.parse(response.json());
    return { id: session.user.id, email, token: session.token };
  }

  function requestReset(email: string, ip = nextIp()) {
    return app.inject({
      method: 'POST',
      url: '/auth/password-reset/request',
      remoteAddress: ip,
      payload: { email },
    });
  }

  function confirm(token: string, newPassword = NEW_PASSWORD, ip = nextIp()) {
    return app.inject({
      method: 'POST',
      url: '/auth/password-reset/confirm',
      remoteAddress: ip,
      payload: { token, newPassword },
    });
  }

  function login(email: string, password: string, ip = nextIp()) {
    return app.inject({
      method: 'POST',
      url: '/auth/login',
      remoteAddress: ip,
      payload: { email, password },
    });
  }

  /** The reset requests written for a user, oldest first. */
  async function resetEvents(userId: string): Promise<EventEnvelope<{ userId: string }>[]> {
    const rows = await database.db
      .select()
      .from(outboxEvents)
      .where(and(eq(outboxEvents.aggregateId, userId), eq(outboxEvents.eventType, EVENT)))
      .orderBy(outboxEvents.createdAt);
    return rows.map((row) => ({
      eventId: row.id,
      type: row.eventType,
      aggregateType: row.aggregateType,
      aggregateId: row.aggregateId,
      occurredAt: row.createdAt.toISOString(),
      payload: row.payload as { userId: string },
    }));
  }

  async function countResetEvents(): Promise<number> {
    const [row] = await database.db
      .select({ count: sql<number>`count(*)::int` })
      .from(outboxEvents)
      .where(eq(outboxEvents.eventType, EVENT));
    return row?.count ?? 0;
  }

  /** Requests a reset for the user and runs the email job; the token from the emailed link. */
  async function emailedToken(user: { id: string; email: string }): Promise<string> {
    expect((await requestReset(user.email)).statusCode).toBe(204);
    const event = (await resetEvents(user.id)).at(-1);
    if (event === undefined) throw new Error('No reset request written');
    await job.handle(event);
    return tokenFrom(sender.sent.at(-1));
  }

  function tokenFrom(email: EmailMessage | undefined): string {
    const match = /\/reset-password#token=([^\s"]+)/.exec(email?.text ?? '');
    if (match?.[1] === undefined) throw new Error('No reset link in the email');
    return decodeURIComponent(match[1]);
  }

  async function sessionCount(userId: string): Promise<number> {
    const rows = await database.db.select().from(sessions).where(eq(sessions.userId, userId));
    return rows.length;
  }

  it('emails a link; the link sets a new password once and ends every session', async () => {
    const user = await register();
    await login(user.email, PASSWORD);
    expect(await sessionCount(user.id)).toBe(2);

    const token = await emailedToken(user);

    const [email] = sender.sent;
    expect(email?.to).toBe(user.email);
    expect(email?.subject).toBe('Відновлення пароля');
    expect(email?.text).toContain(`${STOREFRONT}/reset-password#token=`);
    // Only a hash is stored, valid for about an hour.
    const [row] = await database.db.select().from(users).where(eq(users.id, user.id));
    expect(row?.passwordResetTokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row?.passwordResetTokenHash).not.toBe(token);
    const lifetimeMs = (row?.passwordResetExpiresAt?.getTime() ?? 0) - Date.now();
    expect(lifetimeMs).toBeGreaterThan(59 * 60_000);
    expect(lifetimeMs).toBeLessThanOrEqual(60 * 60_000);

    expect((await confirm(token)).statusCode).toBe(204);

    expect(await sessionCount(user.id)).toBe(0);
    const stale = await app.inject({
      method: 'GET',
      url: '/me',
      headers: { authorization: `Bearer ${user.token}` },
    });
    expect(stale.statusCode).toBe(401);
    expect((await login(user.email, PASSWORD)).statusCode).toBe(401);
    expect((await login(user.email, NEW_PASSWORD)).statusCode).toBe(200);
    const [after] = await database.db.select().from(users).where(eq(users.id, user.id));
    expect(after?.passwordHash).toMatch(/^\$argon2id\$/);
    expect(after).toMatchObject({ passwordResetTokenHash: null, passwordResetExpiresAt: null });

    const used = await confirm(token, 'yet another long passphrase');
    expect(used.statusCode).toBe(400);
    expect(problemDetailsSchema.parse(used.json()).code).toBe('invalid_password_reset_token');
  });

  it('verifies the email too: the owner of an address takes the account back (#476 U1)', async () => {
    const user = await register();
    const verification = app.get(EmailVerificationService);
    const link = await verification.issueToken(user.id);

    expect((await confirm(await emailedToken(user))).statusCode).toBe(204);

    const [row] = await database.db.select().from(users).where(eq(users.id, user.id));
    const verifiedAt = row?.emailVerifiedAt;
    expect(verifiedAt).toBeInstanceOf(Date);
    // The confirmation link is used up; opened now, it says what is true and changes nothing (U9).
    expect(row?.emailVerificationTokenHash).toBeNull();
    await verification.verify(user.id, link?.token ?? '');
    // Whoever signed up is out, and a second reset keeps the first date.
    expect(await sessionCount(user.id)).toBe(0);
    expect((await confirm(await emailedToken(user))).statusCode).toBe(204);
    const [again] = await database.db.select().from(users).where(eq(users.id, user.id));
    expect(again?.emailVerifiedAt).toEqual(verifiedAt);
    // The name only once the address is confirmed: it may be a stranger's text (#476 U4).
    expect(sender.sent.map(({ text }) => text.split('\n')[0])).toEqual([
      'Вітаємо!',
      'Вітаємо, Олена!',
    ]);
  });

  it('sends a colleague whose second factor was removed a link, and it works (#575)', async () => {
    const user = await register();
    await database.db.transaction((tx) => app.get(PasswordResetService).endPassword(user.id, tx));
    expect((await login(user.email, PASSWORD)).statusCode).toBe(401);
    const [event] = await resetEvents(user.id);
    if (event === undefined) throw new Error('No reset request written');
    await job.handle(job.schema.parse(event));
    expect(sender.sent.at(-1)?.subject).toBe('Задайте новий пароль');
    expect((await confirm(tokenFrom(sender.sent.at(-1)))).statusCode).toBe(204);
    expect((await login(user.email, NEW_PASSWORD)).statusCode).toBe(200);
  });

  it('links an English account to the English page, and that link works (#310)', async () => {
    const user = await register('en');

    const token = await emailedToken(user);

    expect(sender.sent.at(-1)?.text).toContain(`${STOREFRONT}/en/reset-password#token=`);
    expect((await confirm(token)).statusCode).toBe(204);
  });

  it('answers the same for an unknown email, and writes nothing', async () => {
    const user = await register();
    const before = await countResetEvents();

    const unknown = await requestReset(`nobody-${randomUUID()}@example.com`);
    const known = await requestReset(user.email);

    expect(unknown.statusCode).toBe(204);
    expect(known.statusCode).toBe(204);
    expect(unknown.body).toBe(known.body);
    expect(unknown.headers['content-type']).toBe(known.headers['content-type']);
    expect(await countResetEvents()).toBe(before + 1);
    expect(await resetEvents(user.id)).toHaveLength(1);
  });

  it('refuses an expired token and an unknown one, and changes nothing', async () => {
    const user = await register();
    const token = await emailedToken(user);
    await database.db
      .update(users)
      .set({ passwordResetExpiresAt: sql`now() - interval '1 second'` })
      .where(eq(users.id, user.id));

    const expired = await confirm(token);
    expect(expired.statusCode).toBe(400);
    expect(problemDetailsSchema.parse(expired.json()).code).toBe('invalid_password_reset_token');
    const unknown = await confirm('x'.repeat(43));
    expect(problemDetailsSchema.parse(unknown.json()).code).toBe('invalid_password_reset_token');
    const malformed = await confirm('short');
    expect(problemDetailsSchema.parse(malformed.json()).code).toBe('validation_error');

    expect(await sessionCount(user.id)).toBe(1);
    expect((await login(user.email, PASSWORD)).statusCode).toBe(200);
  });

  it('a newer link replaces the older one; a repeat of a sent email changes nothing', async () => {
    const user = await register();
    expect((await requestReset(user.email)).statusCode).toBe(204);
    const [first] = await resetEvents(user.id);
    if (first === undefined) throw new Error('No reset request written');
    await job.handle(first);
    // The same event again (a retried job): no second email, the link stays valid.
    await job.handle(first);
    expect(sender.sent).toHaveLength(1);
    const firstToken = tokenFrom(sender.sent[0]);

    const secondToken = await emailedToken(user);

    expect((await confirm(firstToken)).statusCode).toBe(400);
    expect((await confirm(secondToken)).statusCode).toBe(204);
  });

  it('refuses a breached password without using the link up', async () => {
    const user = await register();
    const token = await emailedToken(user);
    hibp.use(hibpRange(['a breached long passphrase']));

    const breached = await confirm(token, 'a breached long passphrase');

    expect(breached.statusCode).toBe(400);
    const [error] = validationProblemSchema.parse(breached.json()).errors;
    expect(error).toMatchObject({ pointer: '/newPassword', code: 'password_breached' });
    expect(await sessionCount(user.id)).toBe(1);
    expect((await confirm(token)).statusCode).toBe(204);
  });

  it('keeps an emailed link working when the password changes meanwhile (#484 Y1)', async () => {
    const user = await register();
    const token = await emailedToken(user);

    const changed = await app.inject({
      method: 'POST',
      url: '/me/password',
      headers: { authorization: `Bearer ${user.token}` },
      payload: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
    });
    expect(changed.statusCode).toBe(200);

    // The owner of the address takes the account back, and the other person is signed out.
    expect((await confirm(token, 'yet another long passphrase')).statusCode).toBe(204);
    expect(await sessionCount(user.id)).toBe(0);
    expect((await login(user.email, NEW_PASSWORD)).statusCode).toBe(401);
    expect((await login(user.email, 'yet another long passphrase')).statusCode).toBe(200);
  });

  it('changes the password and ends the sessions together, or neither (#484 TY5)', async () => {
    const user = await register();
    const token = await emailedToken(user);
    const store = app.get<SessionStore>(SESSION_STORE);
    const revoke = store.revokeAllForUser.bind(store);
    const failing = vi.spyOn(store, 'revokeAllForUser').mockImplementationOnce(async (...args) => {
      await revoke(...args);
      throw new Error('connection lost');
    });

    expect((await confirm(token)).statusCode).toBe(500);
    failing.mockRestore();

    expect(await sessionCount(user.id)).toBe(1);
    // The link was not used up, so trying again works.
    expect((await confirm(token)).statusCode).toBe(204);
    expect(await sessionCount(user.id)).toBe(0);
  });

  it('tells only one of two confirmations at once that its password was set (#427 TO10)', async () => {
    const user = await register();
    const token = await emailedToken(user);
    const passwords = [NEW_PASSWORD, 'yet another long passphrase'];

    const answers = await Promise.all(passwords.map((password) => confirm(token, password)));

    expect(answers.map(({ statusCode }) => statusCode).sort()).toEqual([204, 400]);
    for (const [index, password] of passwords.entries()) {
      const set = answers[index]?.statusCode === 204;
      expect((await login(user.email, password)).statusCode).toBe(set ? 200 : 401);
    }
    // One change, one email about it (#588).
    const events = await database.db
      .select({ payload: outboxEvents.payload })
      .from(outboxEvents)
      .where(
        and(
          eq(outboxEvents.aggregateId, user.id),
          eq(outboxEvents.eventType, 'user.password_changed'),
        ),
      );
    expect(events).toEqual([{ payload: { userId: user.id, change: 'reset' } }]);
  });

  it('spends no breach lookup on a dead link (#427 TO11)', async () => {
    let lookups = 0;
    const count = () => {
      lookups += 1;
    };
    hibp.events.on('request:start', count);
    try {
      expect((await confirm('x'.repeat(43))).statusCode).toBe(400);
      expect(lookups).toBe(0);
    } finally {
      hibp.events.removeListener('request:start', count);
    }
  });

  describe('failed sign-ins before the reset (#427 O4)', () => {
    const LIMIT = RATE_LIMITS.loginFailuresPerAccount.limit;

    async function lockedOut(ip: string) {
      const user = await register();
      for (let attempt = 0; attempt < LIMIT; attempt += 1) {
        expect((await login(user.email, 'a wrong passphrase', ip)).statusCode).toBe(401);
      }
      expect((await login(user.email, PASSWORD, ip)).statusCode).toBe(429);
      return user;
    }

    it('are forgotten at the address that used the link, so the new password works', async () => {
      const ip = nextIp();
      const user = await lockedOut(ip);

      expect((await confirm(await emailedToken(user), NEW_PASSWORD, ip)).statusCode).toBe(204);

      expect((await login(user.email, NEW_PASSWORD, ip)).statusCode).toBe(200);
    });

    it('stay counted for everybody else, and without a live link', async () => {
      const guesser = nextIp();
      const user = await lockedOut(guesser);

      expect((await confirm('x'.repeat(43), NEW_PASSWORD, guesser)).statusCode).toBe(400);
      expect((await login(user.email, PASSWORD, guesser)).statusCode).toBe(429);

      // The owner resets from their own address: the one that guessed is still refused.
      expect((await confirm(await emailedToken(user))).statusCode).toBe(204);
      expect((await login(user.email, NEW_PASSWORD, guesser)).statusCode).toBe(429);
    });

    it('still count towards the limit of the IP, whatever the email', async () => {
      const ip = nextIp();
      const user = await lockedOut(ip);
      const redisClient = app.get<RedisClient>(REDIS_CLIENT);
      const key = `ratelimit:${RATE_LIMITS.loginFailuresPerIp.scope}:${ip}`;
      const before = await redisClient.get(key);

      expect((await confirm(await emailedToken(user), NEW_PASSWORD, ip)).statusCode).toBe(204);

      expect(before).toBe(String(LIMIT));
      expect(await redisClient.get(key)).toBe(before);
    });
  });

  describe('rate limits', () => {
    it('allows three emails an hour per email address, from any IP, then 429', async () => {
      const user = await register();
      for (let attempt = 0; attempt < 3; attempt += 1) {
        expect((await requestReset(user.email)).statusCode).toBe(204);
      }

      const fourth = await requestReset(user.email);

      expect(fourth.statusCode).toBe(429);
      expect(problemDetailsSchema.parse(fourth.json()).code).toBe('rate_limited');
      expect(Number(fourth.headers['retry-after'])).toBeGreaterThan(0);
      expect(await resetEvents(user.id)).toHaveLength(3);
      // Unknown emails count the same, so the limit reveals nothing.
      const unknown = `nobody-${randomUUID()}@example.com`;
      for (let attempt = 0; attempt < 3; attempt += 1) await requestReset(unknown);
      expect((await requestReset(unknown)).statusCode).toBe(429);
    });

    it('allows twenty emails an hour per client IP, whatever the email', async () => {
      const ip = nextIp();
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const response = await requestReset(`nobody-${randomUUID()}@example.com`, ip);
        expect(response.statusCode).toBe(204);
      }

      const refused = await requestReset(`nobody-${randomUUID()}@example.com`, ip);

      expect(refused.statusCode).toBe(429);
      expect((await requestReset(`nobody-${randomUUID()}@example.com`)).statusCode).toBe(204);
    });
  });
});
