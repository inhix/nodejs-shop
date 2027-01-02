import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import type { TestingModule } from '@nestjs/testing';
import { MAX_SUPPORT_MESSAGE_LENGTH, problemDetailsSchema } from '@shop/contracts';
import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../src/app.factory.js';
import { parseConfig } from '../src/config/config.js';
import { RATE_LIMITS } from '../src/http/rate-limit/policies.js';
import { EmailFrames } from '../src/notifications/email-frames.service.js';
import { EMAIL_SENDER, EmailSendError } from '../src/notifications/email-sender.js';
import type { EmailMessage, EmailSender } from '../src/notifications/email-sender.js';
import { emailMessages } from '../src/notifications/notifications.schema.js';
import { SupportMessageEmailJob } from '../src/notifications/support-message-email.job.js';
import { envelopeOf, outboxEvents } from '../src/platform/outbox/outbox.schema.js';
import { SupportRetentionJob } from '../src/support/support-retention.job.js';
import { supportMessages } from '../src/support/support.schema.js';
import { WorkerModule } from '../src/worker/worker.module.js';
import { TEST_FRAMES } from './support/email-frame.js';
import { UNUSED_STORAGE } from './support/config.js';
import { createTestDatabase } from './support/postgres.js';
import type { MigratedDatabase } from './support/postgres.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const EVENT = 'support.message_received';

const MESSAGE = {
  name: 'Олена Коваль',
  email: 'olena@example.com',
  message: 'Добрий день!\nЧи є цей льон у синьому кольорі?',
  orderNumber: 100_123,
  locale: 'uk',
};

class FakeSender implements EmailSender {
  readonly sent: EmailMessage[] = [];
  down = false;

  send(message: EmailMessage): Promise<{ messageId: string }> {
    if (this.down) {
      return Promise.reject(new EmailSendError('down', { code: 'NoAnswer', retryable: true }));
    }
    this.sent.push(message);
    return Promise.resolve({ messageId: randomUUID() });
  }
}

describe('messages from the contact form (#695, real Postgres, Redis down)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let worker: TestingModule;
  const sender = new FakeSender();
  let lastIp = 0;

  beforeAll(async () => {
    database = await createTestDatabase();
    const config = parseConfig({
      ...UNUSED_STORAGE,
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: database.url,
      REDIS_URL: 'redis://127.0.0.1:1',
      EMAIL_SENDER: 'mailpit',
      MAILPIT_URL: 'http://127.0.0.1:1',
      EMAIL_FROM: 'no-reply@shop.example.ua',
      SUPPORT_EMAIL: 'help@shop.example.ua',
      STOREFRONT_URL: 'https://shop.example.ua',
    });
    app = await createApp(config);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    worker = await Test.createTestingModule({ imports: [WorkerModule.forRoot(config)] })
      .overrideProvider(EmailFrames)
      .useValue(TEST_FRAMES)
      .overrideProvider(EMAIL_SENDER)
      .useValue(sender)
      .compile();
  });

  beforeEach(async () => {
    await database.db.delete(supportMessages);
    await database.db.delete(emailMessages);
    await database.db.delete(outboxEvents).where(eq(outboxEvents.eventType, EVENT));
    sender.sent.length = 0;
    sender.down = false;
  });

  afterAll(async () => {
    await worker.close();
    await app.close();
    await database.stop();
  });

  const nextIp = () => `198.51.100.${String((lastIp += 1))}`;
  const send = (body: object, ip = nextIp()) =>
    app.inject({
      method: 'POST',
      url: '/store/support-messages',
      remoteAddress: ip,
      payload: body,
    });
  const stored = () => database.db.select().from(supportMessages);
  const events = async () =>
    (await database.db.select().from(outboxEvents).where(eq(outboxEvents.eventType, EVENT))).map(
      envelopeOf,
    );
  async function runEmailJob(): Promise<void> {
    const job = worker.get(SupportMessageEmailJob);
    for (const event of await events()) await job.handle(job.schema.parse(event));
  }

  it('stores a guest’s message, and the event carries only its ID', async () => {
    const answer = await send(MESSAGE);

    expect(answer.statusCode).toBe(204);
    expect(answer.body).toBe('');
    const [row] = await stored();
    expect(row).toMatchObject(MESSAGE);
    expect((await events()).map(({ payload }) => payload)).toEqual([{ messageId: row?.id }]);
  });

  it('takes a message without an order number', async () => {
    // JSON leaves an undefined field out.
    expect((await send({ ...MESSAGE, orderNumber: undefined })).statusCode).toBe(204);
    expect((await stored())[0]?.orderNumber).toBeNull();
  });

  it.each([
    ['no name', { name: '  ' }],
    ['a name over two lines', { name: 'Олена\nBcc: x@example.com' }],
    ['a wrong email', { email: 'olena' }],
    ['an empty message', { message: ' \n ' }],
    ['a message that is too long', { message: 'а'.repeat(MAX_SUPPORT_MESSAGE_LENGTH + 1) }],
    ['a wrong order number', { orderNumber: 0 }],
    ['an unknown language', { locale: 'de' }],
    ['an unknown field', { website: 'https://spam.example' }],
  ])('refuses %s', async (_case, change) => {
    expect((await send({ ...MESSAGE, ...change })).statusCode).toBe(400);
    expect(await stored()).toEqual([]);
    expect(await events()).toEqual([]);
  });

  it('takes 5 an hour from one address, even with Redis down; mistakes do not count', async () => {
    const ip = nextIp();
    expect((await send({ ...MESSAGE, email: 'olena' }, ip)).statusCode).toBe(400);
    for (let sent = 0; sent < RATE_LIMITS.supportMessagesPerIp.limit; sent += 1) {
      expect((await send(MESSAGE, ip)).statusCode).toBe(204);
    }

    const refused = await send(MESSAGE, ip);

    expect(refused.statusCode).toBe(429);
    expect(problemDetailsSchema.parse(refused.json()).code).toBe('rate_limited');
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    expect(await stored()).toHaveLength(5);
    expect((await send(MESSAGE)).statusCode).toBe(204);
  });

  it('emails the support address once, and an answer goes to the customer', async () => {
    await send({ ...MESSAGE, message: 'Скільки коштує <b>льон</b>?' });

    await runEmailJob();
    await runEmailJob();

    expect(sender.sent).toHaveLength(1);
    const [email] = sender.sent;
    expect(email).toMatchObject({
      to: 'help@shop.example.ua',
      replyTo: 'olena@example.com',
      subject: '[Магазин] Повідомлення з сайту: Олена Коваль',
    });
    expect(email?.text).toContain('Скільки коштує <b>льон</b>?');
    expect(email?.text).toContain('Замовлення: №100123 (номер вписав покупець)');
    expect(email?.html).toContain('Скільки коштує &lt;b&gt;льон&lt;/b&gt;?');
  });

  it('sends the email later when email was down', async () => {
    await send(MESSAGE);
    sender.down = true;
    await expect(runEmailJob()).rejects.toThrow('down');
    sender.down = false;

    await runEmailJob();

    expect(sender.sent.map(({ replyTo }) => replyTo)).toEqual(['olena@example.com']);
  });

  it('sends nothing for a message deleted meanwhile', async () => {
    await send(MESSAGE);
    await database.db.delete(supportMessages);

    await runEmailJob();

    expect(sender.sent).toEqual([]);
  });

  it('deletes messages after 90 days, and no earlier', async () => {
    const message = (name: string, ageMs: number) => ({
      id: sql`uuidv7(${-ageMs} * interval '1 millisecond')`,
      name,
      email: 'olena@example.com',
      message: 'Добрий день',
      locale: 'uk' as const,
    });
    await database.db
      .insert(supportMessages)
      .values([
        message('old', 90 * DAY_MS + 60_000),
        message('recent', 90 * DAY_MS - 60_000),
        message('today', 0),
      ]);

    await worker.get(SupportRetentionJob).handle();

    const left = await database.db
      .select({ name: supportMessages.name })
      .from(supportMessages)
      .orderBy(asc(supportMessages.id));
    expect(left.map(({ name }) => name)).toEqual(['recent', 'today']);
  });
});
