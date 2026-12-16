import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { Locale } from '@shop/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { categories, products, productVariants } from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { EmailSendError } from '../../src/notifications/email-sender.js';
import type { EmailMessage, EmailSender } from '../../src/notifications/email-sender.js';
import { EmailService, recipientHash } from '../../src/notifications/email.service.js';
import { emailMessages } from '../../src/notifications/notifications.schema.js';
import { OrderPlacedEmailJob } from '../../src/notifications/order-placed-email.job.js';
import { orders } from '../../src/orders/orders.schema.js';
import { OrdersService } from '../../src/orders/orders.service.js';
import type { EventEnvelope } from '../../src/platform/outbox/outbox-event.js';
import type { OrderEventPayload } from '../../src/orders/orders.events.js';
import { TokenSealer } from '../../src/platform/sealed-token.js';
import { newSecretToken } from '../../src/platform/secret-token.js';
import { users } from '../../src/users/users.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { startMigratedDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

const STOREFRONT = 'https://shop.example.ua';

/** Records what it would send; can be told to fail. */
class FakeSender implements EmailSender {
  readonly sent: EmailMessage[] = [];
  failure: EmailSendError | undefined;

  send(message: EmailMessage): Promise<{ messageId: string }> {
    if (this.failure !== undefined) return Promise.reject(this.failure);
    this.sent.push(message);
    return Promise.resolve({ messageId: `msg-${String(this.sent.length)}` });
  }
}

describe('order confirmation email (real Postgres, fake sender)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let sender: FakeSender;
  let job: OrderPlacedEmailJob;
  const sealer = new TokenSealer(Buffer.alloc(32, 7));

  beforeAll(async () => {
    database = await startMigratedDatabase();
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
  });

  beforeEach(() => {
    sender = new FakeSender();
    job = jobWith(sender);
  });

  afterAll(async () => {
    await app.close();
    await database.stop();
  });

  function jobWith(emailSender: EmailSender | undefined, configured = true) {
    return new OrderPlacedEmailJob(
      new EmailService(
        database.db,
        emailSender,
        configured
          ? {
              from: { address: 'no-reply@shop.example.ua', name: 'Магазин' },
              storefrontUrl: STOREFRONT,
            }
          : undefined,
      ),
      app.get(OrdersService),
      sealer,
    );
  }

  /** A placed order: a guest's (with its sealed token) or a signed-in customer's. */
  async function placed(options: { guest?: boolean; locale?: Locale } = {}) {
    const [category] = await database.db
      .insert(categories)
      .values({ slug: `cat-${randomUUID()}`, name: { uk: 'Взуття' } })
      .returning();
    const [product] = await database.db
      .insert(products)
      .values({ categoryId: category?.id ?? '', slug: `p-${randomUUID()}`, name: { uk: 'Кеди' } })
      .returning();
    const [variant] = await database.db
      .insert(productVariants)
      .values({ productId: product?.id ?? '', sku: `SKU-${randomUUID()}`, priceAmount: 45_000 })
      .returning();
    let userId: string | null = null;
    if (options.guest === false) {
      const [user] = await database.db
        .insert(users)
        .values({
          email: `user-${randomUUID()}@example.com`,
          passwordHash: 'not a real hash',
          firstName: 'Олена',
          lastName: 'Коваль',
          role: 'customer',
        })
        .returning();
      userId = user?.id ?? null;
    }
    const token = newSecretToken();
    const checkoutKey = `guest:${randomUUID()}`;
    const order = await database.db.transaction((tx) =>
      app.get(OrdersService).placeOrder(
        {
          userId,
          paymentMethod: 'cod',
          customer: {
            email: 'olena@example.com',
            phone: '+380501234567',
            lastName: 'Коваль',
            firstName: 'Олена',
            paternalName: null,
          },
          locale: options.locale ?? 'uk',
          lines: [
            {
              variantId: variant?.id ?? '',
              productName: { uk: 'Кеди', en: 'Sneakers' },
              sku: 'SNK',
              attributes: {},
              unitPriceAmount: 45_000,
              quantity: 1,
            },
          ],
          discountAmount: 0,
          shippingAmount: 0,
          paymentDueAt: null,
          checkoutKey,
          checkoutFingerprint: randomUUID(),
          ...(userId === null && {
            accessToken: { token, sealed: sealer.seal(token, checkoutKey) },
          }),
        },
        tx,
      ),
    );
    return { orderId: order.id, token };
  }

  function event(orderId: string): EventEnvelope<OrderEventPayload> {
    return {
      eventId: randomUUID(),
      type: 'order.placed',
      aggregateType: 'order',
      aggregateId: orderId,
      occurredAt: new Date().toISOString(),
      payload: { orderId, status: 'confirmed', previousStatus: null, paymentMethod: 'cod' },
    };
  }

  async function rowFor(eventId: string) {
    const [row] = await database.db
      .select()
      .from(emailMessages)
      .where(eq(emailMessages.dedupKey, `${eventId}.order_placed`));
    return row;
  }

  it('emails a guest their order with the order link, its token in the fragment', async () => {
    const order = await placed();
    const envelope = event(order.orderId);

    await job.handle(envelope);

    expect(sender.sent).toHaveLength(1);
    const [email] = sender.sent;
    expect(email).toMatchObject({
      from: { address: 'no-reply@shop.example.ua', name: 'Магазин' },
      to: 'olena@example.com',
      tags: { template: 'order_placed' },
    });
    expect(email?.subject).toMatch(/^Замовлення №\d+ прийнято$/);
    expect(email?.text).toContain(
      `${STOREFRONT}/orders/${order.orderId}#token=${encodeURIComponent(order.token)}`,
    );
    expect(await rowFor(envelope.eventId)).toMatchObject({
      template: 'order_placed',
      locale: 'uk',
      status: 'sent',
      providerMessageId: 'msg-1',
      // The address itself is never stored: only its hash, case-insensitive.
      recipientHash: recipientHash(' Olena@Example.com '),
    });
    const row = await rowFor(envelope.eventId);
    expect(JSON.stringify(row)).not.toContain('olena@');
  });

  it('sends once, however often the job runs for the same event', async () => {
    const order = await placed();
    const envelope = event(order.orderId);

    await job.handle(envelope);
    await job.handle(envelope);
    await jobWith(sender).handle(envelope);

    expect(sender.sent).toHaveLength(1);
  });

  it('links a customer to the order without a token, in English for an English order', async () => {
    const order = await placed({ guest: false, locale: 'en' });

    await job.handle(event(order.orderId));

    const [email] = sender.sent;
    expect(email?.subject).toMatch(/^Order No\. \d+ received$/);
    expect(email?.text).toContain(`${STOREFRONT}/orders/${order.orderId}\n`);
    expect(email?.text).not.toContain('#token=');
    expect(email?.text).toContain('Sneakers × 1');
  });

  it('tells a guest whose token was already cleared how to open the order', async () => {
    const order = await placed();
    await database.db
      .update(orders)
      .set({ accessTokenSealed: null })
      .where(eq(orders.id, order.orderId));

    await job.handle(event(order.orderId));

    expect(sender.sent[0]?.text).not.toContain('#token=');
    expect(sender.sent[0]?.text).toContain('Відкрийте посилання в тому браузері');
  });

  it('retries when the provider is busy, keeping the email pending; fails a refusal for good', async () => {
    const busy = await placed();
    const busyEvent = event(busy.orderId);
    sender.failure = new EmailSendError('busy', { code: 'ThrottlingException', retryable: true });
    await expect(job.handle(busyEvent)).rejects.toBeInstanceOf(EmailSendError);
    expect((await rowFor(busyEvent.eventId))?.status).toBe('pending');
    sender.failure = undefined;
    await job.handle(busyEvent);
    expect((await rowFor(busyEvent.eventId))?.status).toBe('sent');

    const refused = await placed();
    const refusedEvent = event(refused.orderId);
    sender.failure = new EmailSendError('no', { code: 'MessageRejected', retryable: false });
    await job.handle(refusedEvent);
    expect(await rowFor(refusedEvent.eventId)).toMatchObject({
      status: 'failed',
      failureReason: 'MessageRejected',
    });
    sender.failure = undefined;
    await job.handle(refusedEvent);
    expect(sender.sent).toHaveLength(1);
  });

  it('sends nothing and records nothing while email is off', async () => {
    const order = await placed();
    const envelope = event(order.orderId);

    await jobWith(undefined, false).handle(envelope);

    expect(await rowFor(envelope.eventId)).toBeUndefined();
  });

  it('runs in the notifications queue on order.placed', () => {
    expect(job).toMatchObject({ queue: 'notifications', name: 'notifications.order_placed' });
    expect(job.consumes.type).toBe('order.placed');
  });
});
