import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import type { TestingModule } from '@nestjs/testing';
import { problemDetailsSchema } from '@shop/contracts';
import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import {
  BACK_IN_STOCK_BATCH,
  BackInStockJob,
  BackInStockRetentionJob,
} from '../../src/catalog/back-in-stock.job.js';
import { BackInStockService } from '../../src/catalog/back-in-stock.service.js';
import {
  backInStockRequests,
  categories,
  products,
  productVariants,
} from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { RATE_LIMITS } from '../../src/http/rate-limit/policies.js';
import { stockLevels } from '../../src/inventory/inventory.schema.js';
import { BackInStockEmailJob } from '../../src/notifications/back-in-stock-email.job.js';
import { EmailFrames } from '../../src/notifications/email-frames.service.js';
import { EMAIL_SENDER, EmailSendError } from '../../src/notifications/email-sender.js';
import type { EmailMessage, EmailSender } from '../../src/notifications/email-sender.js';
import { LateEmailsJob } from '../../src/notifications/late-emails.job.js';
import { emailMessages } from '../../src/notifications/notifications.schema.js';
import { envelopeOf, outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { WorkerModule } from '../../src/worker/worker.module.js';
import { TEST_FRAMES } from '../support/email-frame.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

const EVENT = 'catalog.back_in_stock';
const EMAIL = 'olena@example.com';
const SHOP = 'https://shop.example.ua';

type Refusal = 'down' | 'refused';

class FakeSender implements EmailSender {
  readonly sent: EmailMessage[] = [];
  refusal: Refusal | undefined;

  send(message: EmailMessage): Promise<{ messageId: string }> {
    if (this.refusal !== undefined) {
      const retryable = this.refusal === 'down';
      return Promise.reject(new EmailSendError('no', { code: 'Refused', retryable }));
    }
    this.sent.push(message);
    return Promise.resolve({ messageId: randomUUID() });
  }
}

interface VariantOptions {
  readonly stock?: number;
  readonly fabric?: boolean;
  readonly minQuantity?: number;
  readonly status?: 'draft' | 'active';
}

describe('an email when a sold-out variant is back (#751, real Postgres, Redis down)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let worker: TestingModule;
  let categoryId: string;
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
      STOREFRONT_URL: SHOP,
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
    const [category] = await database.db
      .insert(categories)
      .values({ slug: 'fabric', name: { uk: 'Тканини' } })
      .returning();
    categoryId = category?.id ?? '';
  });

  beforeEach(async () => {
    await database.db.delete(backInStockRequests);
    await database.db.delete(emailMessages);
    await database.db.delete(outboxEvents);
    sender.sent.length = 0;
    sender.refusal = undefined;
  });

  afterAll(async () => {
    await worker.close();
    await app.close();
    await database.stop();
  });

  async function variant(options: VariantOptions = {}) {
    const { stock = 0, fabric = true, minQuantity = fabric ? 5 : 1, status = 'active' } = options;
    const slug = `p-${randomUUID()}`;
    const [product] = await database.db
      .insert(products)
      .values({
        categoryId,
        slug,
        status,
        name: { uk: 'Льон <м’який>', en: 'Linen', ru: 'Лён' },
      })
      .returning();
    const [row] = await database.db
      .insert(productVariants)
      .values({
        productId: product?.id ?? '',
        sku: `SKU-${randomUUID()}`,
        priceAmount: 9_000,
        attributes: { color: 'синій' },
        ...(fabric && { measure: 'length' as const }),
        minQuantity,
      })
      .returning();
    const id = row?.id ?? '';
    await database.db.insert(stockLevels).values({ variantId: id, onHand: stock });
    return { id, slug, productId: product?.id ?? '' };
  }

  const nextIp = () => `198.51.100.${String((lastIp += 1))}`;
  const post = (url: string, payload: object, remoteAddress = nextIp()) =>
    app.inject({ method: 'POST', url, remoteAddress, payload });
  const ask = (variantId: string, change: object = {}, ip?: string) =>
    post('/store/back-in-stock-requests', { variantId, email: EMAIL, locale: 'uk', ...change }, ip);
  const setStock = (variantId: string, onHand: number, reserved = 0) =>
    database.db
      .update(stockLevels)
      .set({ onHand, reserved })
      .where(eq(stockLevels.variantId, variantId));
  const waiting = () =>
    database.db.select().from(backInStockRequests).orderBy(asc(backInStockRequests.id));
  const events = async () =>
    (await database.db.select().from(outboxEvents).where(eq(outboxEvents.eventType, EVENT))).map(
      envelopeOf,
    );
  const check = () => worker.get(BackInStockJob).handle();
  const pass = (minutes: number) =>
    database.db
      .update(backInStockRequests)
      .set({ backSince: sql`back_since - make_interval(mins => ${minutes}::int)` });
  async function runEmailJob(): Promise<void> {
    const job = worker.get(BackInStockEmailJob);
    for (const event of await events()) await job.handle(job.schema.parse(event));
  }
  /** The job sees it back, ten minutes go by, the job runs again and the emails go out. */
  async function tenMinutesLater(): Promise<void> {
    await check();
    await pass(10);
    await check();
    await runEmailJob();
  }

  it('sends one email in the language of the page, then forgets the address', async () => {
    const { id, slug } = await variant();
    expect((await ask(id, { email: ' Olena@Example.com ', locale: 'ru' })).statusCode).toBe(204);
    await setStock(id, 30);

    await tenMinutesLater();

    expect(sender.sent).toHaveLength(1);
    const [email] = sender.sent;
    expect(email).toMatchObject({ to: EMAIL, subject: 'Снова в наличии: Лён' });
    expect(email?.text).toContain('Лён, синій');
    expect(email?.text).toContain(`${SHOP}/ru/product/${slug}?variant=${id}`);
    expect(await waiting()).toEqual([]);

    await tenMinutesLater();
    expect(sender.sent).toHaveLength(1);
    // Neither the queue nor the record of the email holds the address.
    const kept = [await events(), await database.db.select().from(emailMessages)];
    expect(JSON.stringify(kept)).not.toContain(EMAIL);
  });

  it('escapes the product’s name in the HTML', async () => {
    const { id } = await variant();
    await ask(id);
    await setStock(id, 30);
    await tenMinutesLater();
    expect(sender.sent[0]?.html).toContain('Льон &lt;м’який&gt;, синій');
  });

  it.each([
    ['2.9 m of fabric', {}, 29, 0],
    ['3 m of fabric', {}, 30, 1],
    ['3 m with some of it reserved', {}, 30, 0, 1],
    ['3 m of a fabric sold from 5 m', { minQuantity: 50 }, 30, 0],
    ['5 m of a fabric sold from 5 m', { minQuantity: 50 }, 50, 1],
    ['one piece', { fabric: false }, 1, 1],
  ])('with %s back', async (_case, options, onHand, emails, reserved = 0) => {
    const { id } = await variant(options);
    expect((await ask(id)).statusCode).toBe(204);
    await setStock(id, onHand, reserved);
    await tenMinutesLater();
    expect(sender.sent).toHaveLength(emails);
    expect(await waiting()).toHaveLength(1 - emails);
  });

  it('waits ten minutes, and starts again when it sells out in between', async () => {
    const { id } = await variant();
    await ask(id);
    await setStock(id, 100);
    await check();
    await pass(9);
    await check();
    expect(await events()).toEqual([]);

    await setStock(id, 0);
    await check();
    expect((await waiting())[0]?.backSince).toBeNull();
    await setStock(id, 100);
    await check();
    await pass(9);
    await check();
    expect(await events()).toEqual([]);
    await pass(1);
    await check();
    expect(await events()).toHaveLength(1);
  });

  it('sends nothing when it sells out just before the email, and the person goes on waiting', async () => {
    const { id } = await variant();
    await ask(id);
    await setStock(id, 100);
    await check();
    await pass(10);
    await check();
    await setStock(id, 0);
    await runEmailJob();
    expect(sender.sent).toEqual([]);
    expect(await waiting()).toMatchObject([{ backSince: null, notifiedAt: null }]);

    await setStock(id, 100);
    await tenMinutesLater();
    expect(sender.sent).toHaveLength(1);
  });

  it('sends no second email when the first is out and the request could not be deleted', async () => {
    const { id } = await variant();
    await ask(id, { email: 'second@example.com' });
    await setStock(id, 100);
    const forget = vi
      .spyOn(worker.get(BackInStockService), 'forget')
      .mockRejectedValueOnce(new Error('the database is away'));
    await expect(tenMinutesLater()).rejects.toThrow('away');
    forget.mockRestore();
    expect(sender.sent).toHaveLength(1);

    // Sold out before the job runs again, and back later.
    await setStock(id, 0);
    await runEmailJob();
    expect(await waiting()).toEqual([]);
    await setStock(id, 100);
    await tenMinutesLater();
    expect(sender.sent).toHaveLength(1);
  });

  it('sends nothing while the product is off sale, and writes once it is on sale again', async () => {
    const { id, productId } = await variant();
    await ask(id);
    const status = (value: 'draft' | 'active') =>
      database.db.update(products).set({ status: value }).where(eq(products.id, productId));
    await status('draft');
    await setStock(id, 100);
    await tenMinutesLater();
    expect(sender.sent).toEqual([]);
    await status('active');
    await tenMinutesLater();
    expect(sender.sent).toHaveLength(1);
  });

  it('keeps the address while email is down, and sends once when it works again', async () => {
    const { id } = await variant();
    await ask(id);
    await setStock(id, 100);
    sender.refusal = 'down';
    await expect(tenMinutesLater()).rejects.toThrow(EmailSendError);
    expect(await waiting()).toHaveLength(1);

    sender.refusal = undefined;
    await database.db.update(emailMessages).set({
      createdAt: sql`now() - interval '1 hour'`,
      updatedAt: sql`now() - interval '1 hour'`,
    });
    await worker.get(LateEmailsJob).handle();
    expect(sender.sent).toHaveLength(1);
    expect(await waiting()).toEqual([]);
  });

  it('forgets an address the email service refuses for good', async () => {
    const { id } = await variant();
    await ask(id);
    await setStock(id, 100);
    sender.refusal = 'refused';
    await tenMinutesLater();
    expect(await waiting()).toEqual([]);
  });

  it('tells each person once when two workers run together, over more than one batch', async () => {
    const { id } = await variant({ fabric: false });
    const people = BACK_IN_STOCK_BATCH + 20;
    await database.db.insert(backInStockRequests).values(
      Array.from({ length: people }, (_, index) => ({
        variantId: id,
        email: `person-${String(index)}@example.com`,
        locale: 'uk' as const,
      })),
    );
    await setStock(id, 1);
    await check();
    await pass(10);
    await Promise.all([check(), check()]);
    // One that found the other's rows locked leaves them to it; nobody is left after a third run.
    await check();
    const told = (await events()).map(({ aggregateId }) => aggregateId);
    expect(told).toHaveLength(people);
    expect(new Set(told).size).toBe(people);
  });

  it('answers the same when asked twice, also at once, and keeps one request', async () => {
    const { id } = await variant();
    const answers = await Promise.all([ask(id), ask(id)]);
    answers.push(await ask(id, { locale: 'en' }));
    expect(answers.map(({ statusCode, body }) => [statusCode, body])).toEqual(
      Array.from({ length: 3 }, () => [204, '']),
    );
    expect(await waiting()).toMatchObject([{ email: EMAIL, locale: 'en' }]);
  });

  it('refuses what can be ordered now, and what is not on sale', async () => {
    const { id: available } = await variant({ stock: 5 });
    const refused = await ask(available);
    expect(refused.statusCode).toBe(409);
    expect(problemDetailsSchema.parse(refused.json()).code).toBe('in_stock');
    const { id: draft } = await variant({ status: 'draft' });
    expect((await ask(draft)).statusCode).toBe(404);
    expect((await ask(randomUUID())).statusCode).toBe(404);
    expect(await waiting()).toEqual([]);
  });

  it('takes a request for fabric with less left than its smallest cut', async () => {
    const { id } = await variant({ stock: 4 });
    expect((await ask(id)).statusCode).toBe(204);
  });

  it.each([
    ['a wrong email', { email: 'olena' }],
    ['a wrong variant', { variantId: '1' }],
    ['an unknown language', { locale: 'de' }],
    ['an unknown field', { name: 'Олена' }],
  ])('refuses %s', async (_case, change) => {
    const { id } = await variant();
    expect((await ask(id, change)).statusCode).toBe(400);
    expect(await waiting()).toEqual([]);
  });

  it('limits one visitor, and one address from any visitor, even with Redis down', async () => {
    const { id } = await variant();
    const ip = nextIp();
    for (let index = 0; index < RATE_LIMITS.backInStockPerIp.limit; index += 1) {
      const answer = await ask(id, { email: `someone-${String(index)}@example.com` }, ip);
      expect(answer.statusCode).toBe(204);
    }
    expect((await ask(id, { email: 'another@example.com' }, ip)).statusCode).toBe(429);

    const victim = { email: 'victim@example.com' };
    for (let index = 0; index < RATE_LIMITS.backInStockPerEmail.limit; index += 1) {
      expect((await ask(id, victim)).statusCode).toBe(204);
    }
    expect((await ask(id, victim)).statusCode).toBe(429);
  });

  it('the link in the email takes the address off every list, and only that address', async () => {
    const [back, other] = [await variant(), await variant()];
    await ask(back.id, { email: 'stop@example.com' });
    await ask(other.id, { email: 'stop@example.com' });
    await ask(other.id, { email: 'neighbour@example.com' });
    await setStock(back.id, 30);
    await tenMinutesLater();
    const [, token = ''] = /stop-notifications#token=(\S+)/.exec(sender.sent[0]?.text ?? '') ?? [];
    expect(token).not.toBe('');
    // The link does not show the address.
    expect(decodeURIComponent(token)).not.toContain('stop@');

    const url = '/store/back-in-stock-requests/stop';
    expect((await post(url, { token: decodeURIComponent(token) })).statusCode).toBe(204);
    expect((await waiting()).map(({ email }) => email)).toEqual(['neighbour@example.com']);
    expect((await post(url, { token: decodeURIComponent(token) })).statusCode).toBe(204);

    const wrong = await post(url, { token: `${decodeURIComponent(token).slice(0, -4)}AAAA` });
    expect(wrong.statusCode).toBe(400);
    expect(problemDetailsSchema.parse(wrong.json()).code).toBe('invalid_stop_token');
  });

  it('counts who waits for a variant, without those being told already', async () => {
    const { id } = await variant();
    await ask(id, { email: 'one@example.com' });
    await ask(id, { email: 'two@example.com' });
    const requests = app.get(BackInStockService, { strict: false });
    expect(await requests.waitingFor([id, randomUUID()])).toEqual(new Map([[id, 2]]));
    await setStock(id, 30);
    await check();
    await pass(10);
    await check();
    expect(await requests.waitingFor([id])).toEqual(new Map());
  });

  it('deletes requests after six months', async () => {
    const { id } = await variant();
    const request = (age: string, email: string) => ({
      id: sql`uuidv7(-${sql.raw(`interval '${age}'`)})`,
      variantId: id,
      email,
      locale: 'uk' as const,
    });
    await database.db
      .insert(backInStockRequests)
      .values([request('190 days', 'old@example.com'), request('170 days', 'new@example.com')]);
    await worker.get(BackInStockRetentionJob).handle();
    expect((await waiting()).map(({ email }) => email)).toEqual(['new@example.com']);
  });
});
