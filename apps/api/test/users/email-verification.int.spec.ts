import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { problemDetailsSchema, sessionSchema, userSchema } from '@shop/contracts';
import type { Locale } from '@shop/contracts';
import { RedisContainer } from '@testcontainers/redis';
import type { StartedRedisContainer } from '@testcontainers/redis';
import { eq, sql } from 'drizzle-orm';
import { createClient } from 'redis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { parseConfig } from '../../src/config/config.js';
import type { EmailMessage, EmailSender } from '../../src/notifications/email-sender.js';
import { EmailVerificationJob } from '../../src/notifications/email-verification.job.js';
import { EmailService } from '../../src/notifications/email.service.js';
import type { EventEnvelope } from '../../src/platform/outbox/outbox-event.js';
import { outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { EmailVerificationService } from '../../src/users/email-verification.service.js';
import { users } from '../../src/users/users.schema.js';
import { TEST_FRAMES } from '../support/email-frame.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { composeImage } from '../support/images.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

const STOREFRONT = 'https://shop.example.ua';
const PASSWORD = 'correct horse battery staple 42';

class FakeSender implements EmailSender {
  readonly sent: EmailMessage[] = [];
  send(message: EmailMessage): Promise<{ messageId: string }> {
    this.sent.push(message);
    return Promise.resolve({ messageId: `msg-${String(this.sent.length)}` });
  }
}

describe('email verification (real Postgres and Redis)', () => {
  let database: MigratedDatabase;
  let redis: StartedRedisContainer;
  let app: NestFastifyApplication;
  let sender: FakeSender;
  let job: EmailVerificationJob;

  beforeAll(async () => {
    [database, redis] = await Promise.all([
      createTestDatabase(),
      new RedisContainer(composeImage('redis')).start(),
    ]);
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
    job = new EmailVerificationJob(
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
      app.get(EmailVerificationService),
    );
  });

  afterAll(async () => {
    await app.close();
    await Promise.all([database.stop(), redis.stop()]);
  });

  let customers = 0;

  async function register(
    locale: Locale = 'uk',
  ): Promise<{ id: string; email: string; token: string }> {
    const email = `user-${randomUUID()}@example.com`;
    customers += 1;
    const response = await app.inject({
      method: 'POST',
      url: '/auth/register',
      // Each from their own address: sign-ups are limited per IP.
      remoteAddress: `203.0.113.${String(customers)}`,
      headers: { 'user-agent': 'vitest' },
      payload: { email, password: PASSWORD, firstName: 'Олена', lastName: 'Коваль', locale },
    });
    const session = sessionSchema.parse(response.json());
    return { id: session.user.id, email, token: session.token };
  }

  /** The `user.verification_requested` events written for a user, newest last. */
  async function requests(userId: string): Promise<EventEnvelope<{ userId: string }>[]> {
    const rows = await database.db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.aggregateId, userId))
      .orderBy(outboxEvents.createdAt);
    return rows
      .filter((row) => row.eventType === 'user.verification_requested')
      .map((row) => ({
        eventId: row.id,
        type: row.eventType,
        aggregateType: row.aggregateType,
        aggregateId: row.aggregateId,
        occurredAt: row.createdAt.toISOString(),
        payload: row.payload as { userId: string },
      }));
  }

  /** The token from the link in an email. */
  function tokenFrom(email: EmailMessage | undefined): string {
    const match = /\/verify-email#token=([^\s"]+)/.exec(email?.text ?? '');
    if (match?.[1] === undefined) throw new Error('No verification link in the email');
    return decodeURIComponent(match[1]);
  }

  function verify(token: string, sessionToken?: string) {
    return app.inject({
      method: 'POST',
      url: '/auth/verify-email',
      headers: sessionToken === undefined ? {} : { authorization: `Bearer ${sessionToken}` },
      payload: { token },
    });
  }

  function me(sessionToken: string) {
    return app.inject({
      method: 'GET',
      url: '/me',
      headers: { authorization: `Bearer ${sessionToken}` },
    });
  }

  it('asks for the email at registration; the link verifies the address', async () => {
    const user = await register();
    expect(userSchema.parse((await me(user.token)).json()).emailVerified).toBe(false);
    const [request] = await requests(user.id);
    expect(request?.payload).toEqual({ userId: user.id });

    await job.handle(request as EventEnvelope<{ userId: string }>);

    expect(sender.sent).toHaveLength(1);
    const [email] = sender.sent;
    expect(email?.to).toBe(user.email);
    expect(email?.subject).toBe('Підтвердіть свою електронну пошту');
    expect(email?.text).toContain(`${STOREFRONT}/verify-email#token=`);
    // The address is not confirmed: the name may be a stranger's text for its owner (#476 U4).
    expect(email?.text).toMatch(/^Вітаємо!\n/);
    expect(email?.html).not.toContain('Олена');
    expect(email?.replyTo).toBe('help@shop.example.ua');
    // Only a hash is stored.
    const token = tokenFrom(email);
    const [row] = await database.db.select().from(users).where(eq(users.id, user.id));
    expect(row?.emailVerificationTokenHash).not.toBe(token);
    expect(row?.emailVerificationTokenHash).toMatch(/^[0-9a-f]{64}$/);

    expect((await verify(token, user.token)).statusCode).toBe(204);

    expect(userSchema.parse((await me(user.token)).json()).emailVerified).toBe(true);
    const [after] = await database.db.select().from(users).where(eq(users.id, user.id));
    expect(after).toMatchObject({
      emailVerificationTokenHash: null,
      emailVerificationExpiresAt: null,
    });
    expect(after?.emailVerifiedAt).toBeInstanceOf(Date);
  });

  it('says a used link worked, but only in the account that is confirmed (#476 U9)', async () => {
    const user = await register();
    const [request] = await requests(user.id);
    await job.handle(request as EventEnvelope<{ userId: string }>);
    const token = tokenFrom(sender.sent[0]);
    const other = await register();
    expect((await verify(token, user.token)).statusCode).toBe(204);
    const [first] = await database.db.select().from(users).where(eq(users.id, user.id));

    expect((await verify(token, user.token)).statusCode).toBe(204);

    const [second] = await database.db.select().from(users).where(eq(users.id, user.id));
    expect(second?.emailVerifiedAt).toEqual(first?.emailVerifiedAt);
    const elsewhere = await verify(token, other.token);
    expect(elsewhere.statusCode).toBe(400);
    expect(problemDetailsSchema.parse(elsewhere.json()).code).toBe('invalid_verification_token');
    expect(userSchema.parse((await me(other.token)).json()).emailVerified).toBe(false);
    // A live link of another account is still told apart, so its owner can find the right one.
    const [theirs] = await requests(other.id);
    await job.handle(theirs as EventEnvelope<{ userId: string }>);
    expect((await verify(tokenFrom(sender.sent[1]), user.token)).statusCode).toBe(403);
    expect((await verify(token)).statusCode).toBe(401);
  });

  it("never verifies a stranger's account that used the customer's address (#476 U1)", async () => {
    // Somebody signs up with the customer's address; the customer gets the email and opens it.
    const stranger = await register();
    const [request] = await requests(stranger.id);
    await job.handle(request as EventEnvelope<{ userId: string }>);
    const token = tokenFrom(sender.sent[0]);
    const customer = await register();

    const signedOut = await verify(token);
    expect(signedOut.statusCode).toBe(401);
    expect(problemDetailsSchema.parse(signedOut.json()).code).toBe('unauthenticated');
    const elsewhere = await verify(token, customer.token);
    expect(elsewhere.statusCode).toBe(403);
    expect(problemDetailsSchema.parse(elsewhere.json()).code).toBe(
      'verification_for_other_account',
    );

    for (const session of [stranger.token, customer.token]) {
      expect(userSchema.parse((await me(session)).json()).emailVerified).toBe(false);
    }
    // The link was not used up: it still works in its own account.
    expect((await verify(token, stranger.token)).statusCode).toBe(204);
  });

  it('works for a day', async () => {
    const user = await register();
    const [request] = await requests(user.id);
    await job.handle(request as EventEnvelope<{ userId: string }>);

    const [row] = await database.db.select().from(users).where(eq(users.id, user.id));

    const lifetimeMs = (row?.emailVerificationExpiresAt?.getTime() ?? 0) - Date.now();
    expect(lifetimeMs).toBeGreaterThan((24 * 60 - 1) * 60_000);
    expect(lifetimeMs).toBeLessThanOrEqual(24 * 60 * 60_000);
  });

  it('links an English account to the English page, and that link verifies (#310)', async () => {
    const user = await register('en');
    const [request] = await requests(user.id);

    await job.handle(request as EventEnvelope<{ userId: string }>);

    const [email] = sender.sent;
    expect(email?.text).toContain(`${STOREFRONT}/en/verify-email#token=`);
    expect((await verify(tokenFrom(email), user.token)).statusCode).toBe(204);
  });

  it('refuses an expired token and an unknown one', async () => {
    const user = await register();
    const [request] = await requests(user.id);
    await job.handle(request as EventEnvelope<{ userId: string }>);
    await database.db
      .update(users)
      .set({ emailVerificationExpiresAt: sql`now() - interval '1 second'` })
      .where(eq(users.id, user.id));

    expect((await verify(tokenFrom(sender.sent[0]), user.token)).statusCode).toBe(400);
    expect((await verify('x'.repeat(43), user.token)).statusCode).toBe(400);
    const invalid = await verify('short', user.token);
    expect(invalid.statusCode).toBe(400);
    expect(problemDetailsSchema.parse(invalid.json()).code).toBe('validation_error');
  });

  it('a newer link replaces the older one; a repeat of a sent email changes nothing', async () => {
    const user = await register();
    const [first] = await requests(user.id);
    await job.handle(first as EventEnvelope<{ userId: string }>);
    // The same event again (a retried job): no second email, the link stays valid.
    await job.handle(first as EventEnvelope<{ userId: string }>);
    expect(sender.sent).toHaveLength(1);
    const firstToken = tokenFrom(sender.sent[0]);

    await app.get(EmailVerificationService).resend(user.id);
    const [, second] = await requests(user.id);
    await job.handle(second as EventEnvelope<{ userId: string }>);
    const secondToken = tokenFrom(sender.sent[1]);

    expect((await verify(firstToken, user.token)).statusCode).toBe(400);
    expect((await verify(secondToken, user.token)).statusCode).toBe(204);
  });

  it('sends nothing for a user verified meanwhile', async () => {
    const user = await register();
    const [request] = await requests(user.id);
    await database.db
      .update(users)
      .set({ emailVerifiedAt: new Date() })
      .where(eq(users.id, user.id));

    await job.handle(request as EventEnvelope<{ userId: string }>);

    expect(sender.sent).toEqual([]);
  });

  describe('POST /me/email-verification', () => {
    function resend(sessionToken?: string) {
      return app.inject({
        method: 'POST',
        url: '/me/email-verification',
        headers: sessionToken === undefined ? {} : { authorization: `Bearer ${sessionToken}` },
      });
    }

    it('asks for a new email, at most once a minute (429 with Retry-After)', async () => {
      const user = await register();

      expect((await resend(user.token)).statusCode).toBe(204);
      expect(await requests(user.id)).toHaveLength(2);

      const again = await resend(user.token);
      expect(again.statusCode).toBe(429);
      expect(problemDetailsSchema.parse(again.json()).code).toBe('rate_limited');
      expect(Number(again.headers['retry-after'])).toBeGreaterThan(0);
      expect(await requests(user.id)).toHaveLength(2);
    });

    it('stops at five a day', async () => {
      const user = await register();
      const client = createClient({ url: redis.getConnectionUrl() });
      await client.connect();
      const nextMinute = () => client.del(`ratelimit:verify-email-user-minute:${user.id}`);
      for (let sent = 0; sent < 5; sent += 1) {
        expect((await resend(user.token)).statusCode).toBe(204);
        expect(await nextMinute()).toBe(1);
      }

      const sixth = await resend(user.token);
      await client.quit();

      expect(sixth.statusCode).toBe(429);
      // Until the day is over, not the minute.
      expect(Number(sixth.headers['retry-after'])).toBeGreaterThan(23 * 60 * 60);
      // The one at registration and five more.
      expect(await requests(user.id)).toHaveLength(6);
    });

    it('refuses an address already verified with 409, and needs a session', async () => {
      const user = await register();
      await database.db
        .update(users)
        .set({ emailVerifiedAt: new Date() })
        .where(eq(users.id, user.id));

      const verified = await resend(user.token);
      expect(verified.statusCode).toBe(409);
      expect(problemDetailsSchema.parse(verified.json()).code).toBe('email_already_verified');
      expect((await resend()).statusCode).toBe(401);
    });
  });
});
