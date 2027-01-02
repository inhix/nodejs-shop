import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Logger } from '@nestjs/common';
import type { Locale, OrderStatus, PaymentMethod } from '@shop/contracts';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import {
  categories,
  photoSizes,
  productImages,
  products,
  productVariants,
} from '../../src/catalog/catalog.schema.js';
import { EmailPhotosReader } from '../../src/catalog/email-photos.reader.js';
import { parseConfig } from '../../src/config/config.js';
import { EmailSendError } from '../../src/notifications/email-sender.js';
import type { EmailMessage, EmailSender } from '../../src/notifications/email-sender.js';
import {
  EmailInProgressError,
  EmailService,
  recipientHash,
  SEND_LEASE_MS,
} from '../../src/notifications/email.service.js';
import { emailMessages } from '../../src/notifications/notifications.schema.js';
import { OrderEmails } from '../../src/notifications/order-emails.service.js';
import { OrderPlacedEmailJob } from '../../src/notifications/order-placed-email.job.js';
import {
  ExcessPaymentEmailJob,
  OrderCancelledEmailJob,
  OrderPaidEmailJob,
  OrderRefundedEmailJob,
  OrderRefundPendingEmailJob,
  OrderShippedEmailJob,
  OrderSwitchedToCodEmailJob,
} from '../../src/notifications/order-update-emails.job.js';
import {
  ExcessPaymentAlertJob,
  FiscalReceiptFailedAlertJob,
  FiscalReceiptsOverdueAlertJob,
  ManualRefundAlertJob,
  PartlyRefundedAlertJob,
  RefundFailedAlertJob,
  RefundWaitingAlertJob,
  ReturnedToCardAlertJob,
  ShipmentFailedAlertJob,
  ShipmentNeedsCheckAlertJob,
} from '../../src/notifications/staff-alerts.job.js';
import {
  ParcelLostAlertJob,
  TrackingStoppedAlertJob,
} from '../../src/notifications/parcel-alerts.job.js';
import { StaffAlerts } from '../../src/notifications/staff-alerts.service.js';
import { formatMoney } from '../../src/notifications/templates/format.js';
import { payments, refunds } from '../../src/payments/payments.schema.js';
import { PaymentsService } from '../../src/payments/payments.service.js';
import { RefundsService } from '../../src/payments/refunds.service.js';
import { ShipmentsService } from '../../src/shipping/shipments.service.js';
import { shipments } from '../../src/shipping/shipping.schema.js';
import { orders, orderStatusHistory } from '../../src/orders/orders.schema.js';
import { OrdersService } from '../../src/orders/orders.service.js';
import type { EventEnvelope } from '../../src/platform/outbox/outbox-event.js';
import { OBJECT_STORAGE } from '../../src/platform/storage/object-storage.js';
import type { OrderEventPayload } from '../../src/orders/orders.events.js';
import { TokenSealer } from '../../src/platform/sealed-token.js';
import { newSecretToken } from '../../src/platform/secret-token.js';
import { AccountContactReader } from '../../src/users/account-contact.reader.js';
import { users } from '../../src/users/users.schema.js';
import { TEST_FRAMES } from '../support/email-frame.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { gate } from '../support/locks.js';
import { positionKey, reachablePositions } from '../support/order-states.js';
import type { OrderPosition } from '../support/order-states.js';
import { addPickupPoint } from '../support/pickup-points.js';
import { createTestDatabase } from '../support/postgres.js';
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

describe('order emails and staff alerts (real Postgres, fake sender)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let sender: FakeSender;
  let job: OrderPlacedEmailJob;
  const sealer = new TokenSealer(Buffer.alloc(32, 7));

  beforeAll(async () => {
    database = await createTestDatabase();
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
    return new OrderPlacedEmailJob(emailsWith(emailSender, configured));
  }

  function emailsWith(
    emailSender: EmailSender | undefined,
    configured = true,
    photos: Pick<EmailPhotosReader, 'photosOf'> = photosReader(),
  ) {
    return new OrderEmails(
      new EmailService(
        database.db,
        emailSender,
        configured
          ? {
              from: { address: 'no-reply@shop.example.ua', name: 'Магазин' },
              shopName: 'Магазин',
              replyTo: 'help@shop.example.ua',
              storefrontUrl: STOREFRONT,
              staffAlertEmail: 'staff@shop.example.ua',
            }
          : undefined,
        TEST_FRAMES,
      ),
      app.get(OrdersService),
      sealer,
      new AccountContactReader(database.db),
      photos,
    );
  }

  function photosReader() {
    return new EmailPhotosReader(database.db, app.get(OBJECT_STORAGE));
  }

  /** A placed order: a guest's (with its sealed token) or a signed-in customer's. */
  async function placed(
    options: {
      guest?: boolean;
      confirmed?: boolean;
      ownAddress?: boolean;
      locale?: Locale;
      paymentMethod?: PaymentMethod;
    } = {},
  ) {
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
    const email = `user-${randomUUID()}@example.com`;
    let userId: string | null = null;
    if (options.guest === false) {
      const [user] = await database.db
        .insert(users)
        .values({
          email,
          emailVerifiedAt: options.confirmed === true ? new Date() : null,
          passwordHash: 'not a real hash',
          firstName: 'Олена',
          lastName: 'Коваль',
          role: 'customer',
        })
        .returning();
      userId = user?.id ?? null;
    }
    const paymentMethod = options.paymentMethod ?? 'cod';
    const token = newSecretToken();
    const checkoutKey = `guest:${randomUUID()}`;
    const order = await database.db.transaction((tx) =>
      app.get(OrdersService).placeOrder(
        {
          userId,
          paymentMethod,
          customer: {
            email: options.ownAddress === true ? email : 'olena@example.com',
            phone: '+380501234567',
            lastName: 'Коваль',
            firstName: 'Олена',
            paternalName: null,
          },
          customerNote: 'Одним шматком',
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
          paymentDueAt: paymentMethod === 'card' ? new Date(Date.now() + 3_600_000) : null,
          checkoutKey,
          checkoutFingerprint: randomUUID(),
          ...(userId === null && {
            accessToken: { token, sealed: sealer.seal(token, checkoutKey) },
          }),
        },
        tx,
      ),
    );
    return { orderId: order.id, token, productId: product?.id ?? '', variantId: variant?.id ?? '' };
  }

  /** An order moved step by step, as the database allows, to where the state machine can take it. */
  async function placedIn(position: OrderPosition) {
    const path = reachablePositions().get(positionKey(position));
    if (path === undefined) throw new Error(`No order gets to ${positionKey(position)}`);
    const order = await placed({ paymentMethod: path.start.paymentMethod });
    for (const { status, paymentMethod } of path.steps) {
      await database.db
        .update(orders)
        .set({ status, paymentMethod, ...(paymentMethod === 'cod' && { paymentDueAt: null }) })
        .where(eq(orders.id, order.orderId));
    }
    return order;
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

  /** Polls until a run has claimed the event's email (`updated_at` moved past `created_at`). */
  async function claimed(eventId: string): Promise<void> {
    const held = async () => {
      const [row] = await database.db
        .select({ held: sql<boolean>`${emailMessages.updatedAt} > ${emailMessages.createdAt}` })
        .from(emailMessages)
        .where(eq(emailMessages.dedupKey, `${eventId}.order_placed`));
      return row?.held;
    };
    await expect.poll(held, { timeout: 15_000, interval: 10 }).toBe(true);
  }

  it('emails a guest their order with the order link, its token in the fragment', async () => {
    const order = await placed();
    const envelope = event(order.orderId);
    const log = vi.spyOn(Logger.prototype, 'log');

    await job.handle(envelope);

    // The log names the email by its row and the recipient's hash only (#476 TU15).
    expect(log).toHaveBeenCalledWith(expect.anything(), 'Email sent');
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/olena|#token/i);
    log.mockRestore();

    expect(sender.sent).toHaveLength(1);
    const [email] = sender.sent;
    expect(email).toMatchObject({
      from: { address: 'no-reply@shop.example.ua', name: 'Магазин' },
      replyTo: 'help@shop.example.ua',
      to: 'olena@example.com',
      tags: { template: 'order_placed' },
    });
    expect(email?.subject).toMatch(/^Замовлення №\d+ прийнято$/);
    const link = `${STOREFRONT}/orders/${order.orderId}#token=${encodeURIComponent(order.token)}`;
    expect(email?.text).toContain(link);
    // Each part in its own place (#476 TU10).
    expect(email?.text).not.toContain('<');
    expect(email?.html).toMatch(/^<!DOCTYPE html>/);
    expect(email?.html).toContain(`href="${link}"`);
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

  describe('photos of the ordered products (ADR 0062)', () => {
    /** A photo of the product, or of one variant; `ready`: with its copy for emails. */
    async function photo(
      productId: string,
      { variantId = null, sortOrder = 0, ready = true }: PhotoOptions = {},
    ) {
      const key = `products/${productId}/${randomUUID()}.png`;
      const { db } = database;
      await db.insert(productImages).values({ productId, variantId, s3Key: key, sortOrder });
      await db.insert(photoSizes).values({ originalKey: key, widths: [160], emailCopy: ready });
      return `${UNUSED_STORAGE.ASSETS_BASE_URL}/${key.replace('.png', '-email.jpg')}`;
    }

    interface PhotoOptions {
      variantId?: string | null;
      sortOrder?: number;
      ready?: boolean;
    }

    const shownFor = async (variantId: string) =>
      (await photosReader().photosOf([variantId])).get(variantId);

    it('sends the product’s first photo, or the variant’s own, never another variant’s', async () => {
      const { orderId, productId, variantId } = await placed();
      const [other] = await database.db
        .insert(productVariants)
        .values({ productId, sku: `SKU-${randomUUID()}`, priceAmount: 45_000 })
        .returning();
      await photo(productId, { variantId: other?.id ?? '', sortOrder: 0 });
      expect(await shownFor(variantId)).toBeUndefined();
      await photo(productId, { sortOrder: 2 });
      const first = await photo(productId, { sortOrder: 1 });

      await job.handle(event(orderId));
      expect(sender.sent[0]?.html).toContain(`<img src="${first}"`);

      const own = await photo(productId, { variantId, sortOrder: 3 });
      expect(await shownFor(variantId)).toBe(own);
    });

    it('shows none of a deleted product, nor one without its copy for emails', async () => {
      const waiting = await placed();
      await photo(waiting.productId, { ready: false });
      expect(await shownFor(waiting.variantId)).toBeUndefined();

      const gone = await placed();
      const url = await photo(gone.productId);
      expect(await shownFor(gone.variantId)).toBe(url);
      await database.db
        .update(products)
        .set({ deletedAt: new Date() })
        .where(eq(products.id, gone.productId));
      expect(await shownFor(gone.variantId)).toBeUndefined();
    });

    it('sends the email without photos when they cannot be read', async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const { orderId } = await placed();
      const photosOf = () => Promise.reject(new Error('the catalog is down'));
      await new OrderPlacedEmailJob(emailsWith(sender, true, { photosOf })).handle(event(orderId));
      expect(sender.sent).toHaveLength(1);
      expect(warn).toHaveBeenCalledWith(expect.objectContaining({ orderId }), expect.any(String));
      warn.mockRestore();
    });
  });

  it.each([
    ['a guest', {}, 'Вітаємо!'],
    ['an unconfirmed account', { guest: false, ownAddress: true }, 'Вітаємо!'],
    ['another address than the account', { guest: false, confirmed: true }, 'Вітаємо!'],
    ['its own', { guest: false, confirmed: true, ownAddress: true }, 'Вітаємо, Олена!'],
  ] as const)(
    'uses a name and the note only for a confirmed address: %s (#476 U4, #705)',
    async (_, options, hello) => {
      const order = await placed(options);
      await job.handle(event(order.orderId));
      expect(sender.sent[0]?.text.split('\n')[0]).toBe(hello);
      expect(sender.sent[0]?.html.includes('Олена')).toBe(hello.includes('Олена'));
      expect(sender.sent[0]?.html.includes('Одним шматком')).toBe(hello.includes('Олена'));
      expect(sender.sent[0]?.text.includes('Одним шматком')).toBe(hello.includes('Олена'));
    },
  );

  it('sends once, however often the job runs for the same event', async () => {
    const order = await placed();
    const envelope = event(order.orderId);

    await job.handle(envelope);
    await job.handle(envelope);
    await jobWith(sender).handle(envelope);

    expect(sender.sent).toHaveLength(1);
  });

  it('sends once when two runs of the job overlap: the second finds the email claimed', async () => {
    const order = await placed();
    const envelope = event(order.orderId);
    const sending = gate();
    const slow: EmailSender = {
      send: async (message) => {
        await sending.opened;
        return sender.send(message);
      },
    };

    const first = jobWith(slow).handle(envelope);
    await claimed(envelope.eventId);
    // E.g. BullMQ re-running a job it thinks stalled, while the first run is still sending.
    await expect(jobWith(sender).handle(envelope)).rejects.toBeInstanceOf(EmailInProgressError);
    sending.open();
    await first;
    // The retry of the second run finds it sent.
    await jobWith(sender).handle(envelope);

    expect(sender.sent).toHaveLength(1);
    expect((await rowFor(envelope.eventId))?.status).toBe('sent');
  });

  it('lets a retry send an email whose run died holding it, once the claim runs out', async () => {
    const order = await placed();
    const envelope = event(order.orderId);
    const hung: EmailSender = { send: () => new Promise(() => undefined) };
    // A run that claimed the email, then died mid-send (its promise never settles).
    void jobWith(hung).handle(envelope);
    await claimed(envelope.eventId);
    await expect(job.handle(envelope)).rejects.toBeInstanceOf(EmailInProgressError);

    await database.db
      .update(emailMessages)
      .set({ updatedAt: sql`now() - ${SEND_LEASE_MS + 1_000} * interval '1 millisecond'` })
      .where(eq(emailMessages.dedupKey, `${envelope.eventId}.order_placed`));
    await job.handle(envelope);

    expect(sender.sent).toHaveLength(1);
    expect((await rowFor(envelope.eventId))?.status).toBe('sent');
  });

  it('sends once when its row cannot be saved after the provider took it (#476 U7)', async () => {
    const order = await placed();
    const envelope = event(order.orderId);
    // Postgres itself refuses the save, as it would while it restarts.
    await database.db.execute(
      sql`ALTER TABLE email_messages ADD CONSTRAINT no_sent CHECK (status <> 'sent') NOT VALID`,
    );
    try {
      await expect(job.handle(envelope)).rejects.toThrow();
      await expect(job.handle(envelope)).rejects.toThrow();
      // Another worker knows nothing of it: it must find the claim still held.
      await expect(jobWith(sender).handle(envelope)).rejects.toBeInstanceOf(EmailInProgressError);
    } finally {
      await database.db.execute(sql`ALTER TABLE email_messages DROP CONSTRAINT no_sent`);
    }
    await job.handle(envelope);
    const saved = await rowFor(envelope.eventId);
    expect(saved).toMatchObject({ status: 'sent', providerMessageId: 'msg-1' });

    await job.handle(envelope);
    await jobWith(sender).handle(envelope);

    expect(sender.sent).toHaveLength(1);
    // Saved once: nothing is remembered after that.
    expect(await rowFor(envelope.eventId)).toEqual(saved);
  });

  it('links a customer to the order without a token, on the English page for an English order', async () => {
    const order = await placed({ guest: false, locale: 'en' });

    await job.handle(event(order.orderId));

    const [email] = sender.sent;
    expect(email?.subject).toMatch(/^Order No\. \d+ received$/);
    // #310: the storefront serves English under /en (ADR 0025).
    expect(email?.text).toContain(`${STOREFRONT}/en/orders/${order.orderId}\n`);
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

  /** An order event as the relay delivers it. */
  function statusEvent(
    orderId: string,
    status: OrderStatus,
    previousStatus: OrderStatus | null,
  ): EventEnvelope<OrderEventPayload> {
    return {
      eventId: randomUUID(),
      type: `order.${status}`,
      aggregateType: 'order',
      aggregateId: orderId,
      occurredAt: new Date().toISOString(),
      payload: { orderId, status, previousStatus, paymentMethod: 'cod' },
    };
  }

  function envelope<P>(type: string, aggregateId: string, payload: P): EventEnvelope<P> {
    return {
      eventId: randomUUID(),
      type,
      aggregateType: type.split('.')[0] ?? '',
      aggregateId,
      occurredAt: new Date().toISOString(),
      payload,
    };
  }

  /** A succeeded card payment on the order. */
  async function cardPayment(orderId: string, excess = false) {
    const [payment] = await database.db
      .insert(payments)
      .values({
        orderId,
        method: 'card',
        provider: 'monobank',
        providerRef: `inv-${randomUUID()}`,
        status: 'succeeded',
        amount: 45_000,
        currency: 'UAH',
        idempotencyKey: randomUUID(),
        expiresAt: new Date(Date.now() + 1_200_000),
        ...(excess && { excessReason: 'duplicate' as const }),
      })
      .returning();
    return payment?.id ?? '';
  }

  async function refund(
    orderId: string,
    paymentId: string,
    values: {
      reason: 'order' | 'manual';
      status: 'processing' | 'succeeded' | 'failed';
      failureReason?: string;
      method?: 'provider' | 'bank_transfer';
      amount?: number;
    },
  ) {
    const [row] = await database.db
      .insert(refunds)
      .values({
        orderId,
        paymentId,
        method: 'provider',
        amount: 45_000,
        currency: 'UAH',
        ...values,
      })
      .returning();
    return row?.id ?? '';
  }

  describe('order updates (#265)', () => {
    const emails = () => emailsWith(sender);

    it('payment received, once per event', async () => {
      const order = await placedIn({ paymentMethod: 'card', status: 'paid' });
      const paid = statusEvent(order.orderId, 'paid', 'pending_payment');
      const job = new OrderPaidEmailJob(emails());

      await job.handle(paid);
      await job.handle(paid);

      expect(sender.sent).toHaveLength(1);
      expect(sender.sent[0]?.subject).toMatch(/^Оплату замовлення №\d+ отримано$/);
      expect(sender.sent[0]?.text).toContain('Фіскальний чек надійде окремим листом.');
      expect(sender.sent[0]?.to).toBe('olena@example.com');
    });

    it('switched to cash on delivery: nothing to pay by card any more (#476 U8)', async () => {
      const order = await placedIn({ paymentMethod: 'cod', status: 'confirmed' });
      const switched = statusEvent(order.orderId, 'confirmed', 'pending_payment');
      const job = new OrderSwitchedToCodEmailJob(emails());

      await job.handle(switched);
      await job.handle(switched);

      expect(job.consumes.type).toBe('order.confirmed');
      expect(sender.sent).toHaveLength(1);
      expect(sender.sent[0]?.subject).toMatch(/^Замовлення №\d+: оплата при отриманні$/);
      expect(sender.sent[0]?.text).toContain('Платити карткою на сайті більше не потрібно');
    });

    /** A shipped order's parcel, as tracking last saw it. */
    async function parcelOf(orderId: string, status: 'in_transit' | 'lost', waybillNumber: string) {
      const point = await addPickupPoint(database.db);
      await database.db.insert(shipments).values({
        orderId,
        pickupPointId: point.id,
        carrier: 'nova_poshta',
        status,
        waybillRef: randomUUID(),
        waybillNumber,
        weightGrams: 1_000,
        lengthCm: 30,
        widthCm: 20,
        heightCm: 10,
        declaredValueAmount: 45_000,
        codAmount: 45_000,
      });
    }

    it('parcel on its way, with the waybill number', async () => {
      const order = await placedIn({ paymentMethod: 'cod', status: 'shipped' });
      await parcelOf(order.orderId, 'in_transit', '20450000012345');

      await new OrderShippedEmailJob(emails(), app.get(ShipmentsService)).handle(
        statusEvent(order.orderId, 'shipped', 'fulfilling'),
      );

      expect(sender.sent[0]?.subject).toMatch(/в дорозі$/);
      expect(sender.sent[0]?.text).toContain('Номер накладної: 20450000012345');
    });

    it('never says that a destroyed parcel is on its way (#470 S8)', async () => {
      const order = await placedIn({ paymentMethod: 'card', status: 'shipped' });
      await parcelOf(order.orderId, 'lost', '20450000012346');

      await new OrderShippedEmailJob(emails(), app.get(ShipmentsService)).handle(
        statusEvent(order.orderId, 'shipped', 'fulfilling'),
      );

      expect(sender.sent).toEqual([]);
    });

    it('cancelled: unpaid says nothing of money; a paid cancel says it will be returned', async () => {
      const unpaid = await placedIn({ paymentMethod: 'cod', status: 'cancelled' });
      await new OrderCancelledEmailJob(emails()).handle(
        statusEvent(unpaid.orderId, 'cancelled', 'confirmed'),
      );
      const paid = await placedIn({ paymentMethod: 'card', status: 'refund_pending' });
      await new OrderRefundPendingEmailJob(emails()).handle(
        statusEvent(paid.orderId, 'refund_pending', 'paid'),
      );

      expect(sender.sent.map((email) => email.subject.replace(/№\d+/, '№N'))).toEqual([
        'Замовлення №N скасовано',
        'Замовлення №N скасовано',
      ]);
      expect(sender.sent[0]?.text).not.toContain('повернемо');
      expect(sender.sent[1]?.text).toContain('Ми повернемо');
    });

    it('a parcel back with the shop is a received return', async () => {
      const order = await placedIn({ paymentMethod: 'card', status: 'refund_pending' });

      await new OrderRefundPendingEmailJob(emails()).handle(
        statusEvent(order.orderId, 'refund_pending', 'delivered'),
      );

      expect(sender.sent[0]?.subject).toMatch(/^Повернення замовлення №\d+$/);
      expect(sender.sent[0]?.text).toContain('Ми отримали повернення');
    });

    it.each([
      ['system', 'Ми отримали повернення'],
      ['staff', 'не вдалося доставити'],
    ] as const)('a sent parcel ended by %s says "%s" (#433 R2)', async (actorType, words) => {
      const order = await placedIn({ paymentMethod: 'card', status: 'refund_pending' });
      await database.db.insert(orderStatusHistory).values({
        orderId: order.orderId,
        fromStatus: 'shipped',
        toStatus: 'refund_pending',
        event: 'parcel_returned',
        actorType,
      });

      await new OrderRefundPendingEmailJob(emails()).handle(
        statusEvent(order.orderId, 'refund_pending', 'shipped'),
      );

      expect(sender.sent).toHaveLength(1);
      expect(sender.sent[0]?.text).toContain(words);
      expect(sender.sent[0]?.text).toContain('Ми повернемо');
    });

    it.each([
      ['provider', 'на картку'],
      ['bank_transfer', 'банківським переказом'],
    ] as const)('money returned (%s): the refunded amount and how', async (method, how) => {
      const order = await placedIn({ paymentMethod: 'card', status: 'refunded' });
      // Not the order's total, which the email must not use instead (#476 U13).
      await refund(order.orderId, await cardPayment(order.orderId), {
        reason: 'order',
        status: 'succeeded',
        method,
        amount: 44_900,
      });

      await new OrderRefundedEmailJob(emails(), app.get(RefundsService)).handle(
        statusEvent(order.orderId, 'refunded', 'refund_pending'),
      );

      expect(sender.sent[0]?.subject).toMatch(/повернено$/);
      expect(sender.sent[0]?.text).toContain(`Ми повернули ${formatMoney(44_900, 'UAH', 'uk')}`);
      expect(sender.sent[0]?.text).toContain(how);
    });

    it('money returned in the cabinet: the same email, not about an extra payment (#472 T5)', async () => {
      const order = await placedIn({ paymentMethod: 'card', status: 'refunded' });
      const job = new OrderRefundedEmailJob(emails(), app.get(RefundsService));
      const refunded = statusEvent(order.orderId, 'refunded', 'refund_pending');
      const paymentId = await cardPayment(order.orderId);
      // The extra payment of an order paid twice, returned in the cabinet too: not the order's.
      const extra = await cardPayment(order.orderId, true);
      const extraRefund = await refund(order.orderId, extra, {
        reason: 'manual',
        status: 'succeeded',
      });
      await database.db.update(refunds).set({ amount: 100 }).where(eq(refunds.id, extraRefund));
      await expect(job.handle(refunded)).rejects.toThrow('has no refund');
      await refund(order.orderId, paymentId, { reason: 'order', status: 'failed' });
      await expect(job.handle(refunded)).rejects.toThrow('has no refund');
      expect(sender.sent).toEqual([]);

      await refund(order.orderId, paymentId, { reason: 'manual', status: 'succeeded' });
      await job.handle(refunded);
      await job.handle(refunded);

      expect(sender.sent).toHaveLength(1);
      expect(sender.sent[0]?.text).toContain(`${formatMoney(45_000, 'UAH', 'uk')} на картку`);
    });

    it('tells the customer about a payment that goes back at once, once (#433 R9)', async () => {
      const order = await placedIn({ paymentMethod: 'card', status: 'cancelled' });
      const paymentId = await cardPayment(order.orderId, true);
      const excess = envelope('payment.excess', paymentId, {
        paymentId,
        orderId: order.orderId,
        provider: 'monobank' as const,
        excessReason: 'order_not_payable' as const,
        failureReason: null,
      });
      const job = new ExcessPaymentEmailJob(emails(), app.get(PaymentsService));

      await job.handle(excess);
      await job.handle(excess);

      expect(sender.sent).toHaveLength(1);
      expect(sender.sent[0]).toMatchObject({
        to: 'olena@example.com',
        tags: { template: 'payment_excess' },
      });
      expect(sender.sent[0]?.text).toContain(
        `Ми отримали ${formatMoney(45_000, 'UAH', 'uk')} за замовлення №`,
      );
      expect(sender.sent[0]?.text).toContain('але його вже скасовано');
    });

    it('says nothing of a refund in the cabinet while the order goes on', async () => {
      const order = await placedIn({ paymentMethod: 'card', status: 'paid' });
      await refund(order.orderId, await cardPayment(order.orderId), {
        reason: 'manual',
        status: 'succeeded',
      });

      await new OrderRefundedEmailJob(emails(), app.get(RefundsService)).handle(
        statusEvent(order.orderId, 'refunded', 'refund_pending'),
      );

      expect(sender.sent).toEqual([]);
    });

    it('a cancelled paid order says nothing of money to come once it is refunded', async () => {
      const order = await placedIn({ paymentMethod: 'card', status: 'refunded' });

      await new OrderRefundPendingEmailJob(emails()).handle(
        statusEvent(order.orderId, 'refund_pending', 'paid'),
      );

      expect(sender.sent[0]?.subject).toMatch(/скасовано$/);
      expect(sender.sent[0]?.text).not.toContain('повернемо');
    });

    // #476 U5, #433 R6: each email against everywhere the order can be by the time it is sent.
    it.each([
      [
        'order_placed',
        'placed',
        null,
        ['pending_payment', 'confirmed', 'paid', 'fulfilling', 'shipped'],
      ],
      ['order_paid', 'paid', 'pending_payment', ['paid', 'fulfilling']],
      [
        'order_switched_to_cod',
        'confirmed',
        'pending_payment',
        ['confirmed', 'fulfilling', 'shipped'],
      ],
      ['order_shipped', 'shipped', 'fulfilling', ['shipped']],
      ['order_cancelled', 'cancelled', 'confirmed', ['cancelled', 'refund_pending', 'refunded']],
      ['order_cancelled', 'refund_pending', 'paid', ['cancelled', 'refund_pending', 'refunded']],
      ['return_received', 'refund_pending', 'delivered', ['refund_pending', 'refunded']],
      ['order_refunded', 'refunded', 'refund_pending', ['refunded']],
    ] as const)(
      '%s (order.%s from %s) goes out only while it is true',
      async (template, name, previousStatus, trueIn) => {
        const jobs = {
          placed: job,
          paid: new OrderPaidEmailJob(emails()),
          confirmed: new OrderSwitchedToCodEmailJob(emails()),
          shipped: new OrderShippedEmailJob(emails(), app.get(ShipmentsService)),
          cancelled: new OrderCancelledEmailJob(emails()),
          refund_pending: new OrderRefundPendingEmailJob(emails()),
          refunded: new OrderRefundedEmailJob(emails(), app.get(RefundsService)),
        };
        const sentIn = new Set<OrderStatus>();
        for (const { start, steps } of reachablePositions().values()) {
          const position = steps.at(-1) ?? start;
          const { orderId } = await placedIn(position);
          await refund(orderId, await cardPayment(orderId), {
            reason: 'order',
            status: 'succeeded',
          });
          sender.sent.length = 0;

          await jobs[name].handle(
            statusEvent(orderId, name === 'placed' ? 'confirmed' : name, previousStatus),
          );

          if (sender.sent.length > 0) sentIn.add(position.status);
          for (const email of sender.sent) expect(email.tags).toEqual({ template });
        }
        expect([...sentIn].sort()).toEqual([...trueIn].sort());
      },
    );
  });

  describe('staff alerts (#265)', () => {
    const alerts = () =>
      new StaffAlerts(
        new EmailService(
          database.db,
          sender,
          {
            from: { address: 'no-reply@shop.example.ua', name: 'Магазин' },
            shopName: 'Магазин',
            replyTo: 'help@shop.example.ua',
            storefrontUrl: STOREFRONT,
            staffAlertEmail: 'staff@shop.example.ua',
          },
          TEST_FRAMES,
        ),
        app.get(OrdersService),
      );

    const excessAlert = () =>
      new ExcessPaymentAlertJob(alerts(), app.get(PaymentsService), app.get(OrdersService));
    const receiptAlert = () => new FiscalReceiptFailedAlertJob(alerts(), app.get(PaymentsService));

    it('alerts staff to an excess payment, with the order number and no customer details', async () => {
      const order = await placed();
      const paymentId = await cardPayment(order.orderId, true);
      const event = envelope('payment.excess', paymentId, {
        paymentId,
        orderId: order.orderId,
        provider: 'monobank' as const,
        excessReason: 'duplicate' as const,
        failureReason: null,
      });

      await excessAlert().handle(event);
      await excessAlert().handle(event);

      expect(sender.sent).toHaveLength(1);
      const [alert] = sender.sent;
      expect(alert?.to).toBe('staff@shop.example.ua');
      expect(alert?.subject).toMatch(/^\[Магазин\] Зайва оплата: замовлення №\d+$/);
      expect(alert?.text).toContain('замовлення оплачено двічі');
      expect(alert?.text).toContain(formatMoney(45_000, 'UAH', 'uk'));
      expect(`${alert?.text ?? ''}${alert?.html ?? ''}`).not.toMatch(/olena@|380501234567/);
    });

    it('says that the receipts of another sum are made by hand (#569)', async () => {
      const order = await placed();
      const paymentId = await cardPayment(order.orderId, true);
      const event = (id: string) =>
        envelope('payment.excess', id, {
          paymentId: id,
          orderId: order.orderId,
          provider: 'monobank' as const,
          excessReason: 'order_not_payable' as const,
          failureReason: null,
        });
      await excessAlert().handle(event(paymentId));
      await database.db.update(payments).set({ amount: 44_900 }).where(eq(payments.id, paymentId));
      await excessAlert().handle(event(paymentId));

      const [same, other] = sender.sent.map((email) => email.text);
      expect(same).toContain('коли замовлення вже не можна було оплатити');
      expect(same).toContain('видасть обидва чеки');
      expect(other).toContain('сума не така, як у замовленні');
      expect(other).toContain('Чеки на таку суму магазин не видасть');
    });

    it.each([
      ['created', 'Поки що не видавайте чек вручну', 'Якщо ні, видайте його'],
      ['succeeded', 'Якщо ні, видайте його', 'Поки що не видавайте чек вручну'],
    ] as const)(
      'tells staff to issue a receipt by hand only once it is paid: %s (#569)',
      async (status, told, notTold) => {
        const order = await placed();
        // Cash on delivery: its draft is refused while the parcel is still with staff.
        const paymentId = await database.db.transaction(async (tx) => {
          await app.get(PaymentsService).createCodPayment(order.orderId, 45_000, tx);
          if (status === 'succeeded') {
            await app.get(PaymentsService).markCodCollected(order.orderId, tx);
          }
          const [payment] = await tx
            .select({ id: payments.id })
            .from(payments)
            .where(eq(payments.orderId, order.orderId));
          return payment?.id ?? '';
        });

        await receiptAlert().handle(
          envelope('fiscal_receipt.failed', randomUUID(), {
            receiptId: randomUUID(),
            orderId: order.orderId,
            kind: 'sale' as const,
            paymentId,
            reason: 'ettn.wrong_amount',
          }),
        );

        expect(sender.sent[0]?.text).toContain(told);
        expect(sender.sent[0]?.text).not.toContain(notTold);
      },
    );

    it('alerts to a refund made in the cabinet, not to refunds the shop made itself', async () => {
      const order = await placed();
      const paymentId = await cardPayment(order.orderId);
      const own = await refund(order.orderId, paymentId, { reason: 'order', status: 'succeeded' });
      const job = new ManualRefundAlertJob(alerts(), app.get(RefundsService));

      await job.handle(
        envelope('refund.succeeded', own, {
          refundId: own,
          orderId: order.orderId,
          paymentId,
          reason: 'order' as const,
        }),
      );
      expect(sender.sent).toEqual([]);

      const other = await placed();
      const otherPayment = await cardPayment(other.orderId);
      const manual = await refund(other.orderId, otherPayment, {
        reason: 'manual',
        status: 'succeeded',
      });
      await job.handle(
        envelope('refund.succeeded', manual, {
          refundId: manual,
          orderId: other.orderId,
          paymentId: otherPayment,
          reason: 'manual' as const,
        }),
      );
      expect(sender.sent[0]?.subject).toContain('Кошти повернено поза магазином');
    });

    it('alerts to a part of a payment returned in the cabinet (#472 T13)', async () => {
      const order = await placed();
      const paymentId = await cardPayment(order.orderId);
      await new PartlyRefundedAlertJob(alerts(), app.get(PaymentsService)).handle(
        envelope('payment.partly_refunded', paymentId, {
          paymentId,
          orderId: order.orderId,
          provider: 'monobank' as const,
        }),
      );
      expect(sender.sent[0]?.subject).toMatch(/Повернено лише частину оплати: замовлення №\d+$/);
      expect(sender.sent[0]?.text).toContain(formatMoney(45_000, 'UAH', 'uk'));
      expect(sender.sent[0]?.text).toContain('не видасть чек повернення');
    });

    it('alerts to a refused refund with the answer of the provider, and to a failed receipt', async () => {
      const order = await placed();
      const paymentId = await cardPayment(order.orderId);
      const failed = await refund(order.orderId, paymentId, {
        reason: 'order',
        status: 'failed',
        failureReason: 'cash_register.receipts_limit',
      });

      await new RefundFailedAlertJob(alerts(), app.get(RefundsService)).handle(
        envelope('refund.failed', failed, {
          refundId: failed,
          orderId: order.orderId,
          paymentId,
          reason: 'order' as const,
        }),
      );
      await receiptAlert().handle(
        envelope('fiscal_receipt.failed', randomUUID(), {
          receiptId: randomUUID(),
          orderId: order.orderId,
          kind: 'sale' as const,
          reason: 'total_mismatch',
        }),
      );

      expect(sender.sent.map((email) => email.subject.split(':')[0])).toEqual([
        '[Магазин] Повернення коштів не вдалося',
        '[Магазин] Фіскальний чек не видано',
      ]);
      expect(sender.sent[0]?.text).toContain('Відповідь провайдера: cash_register.receipts_limit');
      expect(sender.sent[1]?.text).toContain('Чек: чек продажу');
      expect(sender.sent[1]?.text).toContain('Причина: total_mismatch');
    });

    it('lists the receipts still missing in one alert, telling which to issue by hand (#472)', async () => {
      const event = envelope('fiscal_receipt.overdue', randomUUID(), {
        total: 3,
        receipts: [
          { orderNumber: 1007, kind: 'sale' as const, reason: 'receipt.unknown', givenUp: true },
          { orderNumber: 1012, kind: 'return' as const, reason: 'no_answer', givenUp: false },
        ],
      });

      await new FiscalReceiptsOverdueAlertJob(alerts()).handle(event);
      await new FiscalReceiptsOverdueAlertJob(alerts()).handle(event);

      expect(sender.sent).toHaveLength(1);
      expect(sender.sent[0]?.subject).toBe('[Магазин] Досі не видано фіскальні чеки');
      const text = sender.sent[0]?.text;
      expect(text).toContain('Замовлення №1007: чек продажу, видайте вручну (receipt.unknown)');
      expect(text).toContain('Замовлення №1012: чек повернення, магазин ще пробує (no_answer)');
      expect(text).toContain('…: ще 1');
    });

    it.each([
      [
        'waiting',
        'Не надсилайте переказ: кошти вже повернулися на картку',
        'Якщо ви вже надіслали',
      ],
      ['recorded', 'Кошти повернено двічі: переказом і на картку', 'Номер переказу: ?'],
    ] as const)('alerts to card money back while a transfer is %s (#484)', async (...expected) => {
      const [transfer, title, text] = expected;
      const order = await placed();
      const paymentId = await cardPayment(order.orderId);
      const refundId = await refund(order.orderId, paymentId, {
        reason: 'order',
        status: transfer === 'recorded' ? 'succeeded' : 'failed',
      });
      const event = envelope('refund.returned_to_card', refundId, {
        refundId,
        orderId: order.orderId,
        paymentId,
        reason: 'order' as const,
        transfer,
      });

      const job = new ReturnedToCardAlertJob(alerts(), app.get(RefundsService));
      await job.handle(event);
      await job.handle(event);

      expect(sender.sent).toHaveLength(1);
      expect(sender.sent[0]?.subject).toContain(title);
      expect(sender.sent[0]?.text).toContain(text);
      expect(sender.sent[0]?.text).toContain(formatMoney(45_000, 'UAH', 'uk'));
    });

    it.each([
      [false, 'LiqPay поверне кошти з наступних оплат'],
      [true, 'LiqPay понад 14 днів не підтверджує повернення'],
    ])('alerts to a refund LiqPay pays later, overdue: %s (#472 T6)', async (overdue, title) => {
      const order = await placed();
      const paymentId = await cardPayment(order.orderId);
      const refundId = await refund(order.orderId, paymentId, {
        reason: 'order',
        status: 'processing',
      });

      await new RefundWaitingAlertJob(alerts(), app.get(RefundsService)).handle(
        envelope('refund.waiting_for_income', refundId, {
          refundId,
          orderId: order.orderId,
          paymentId,
          reason: 'order' as const,
          overdue,
        }),
      );

      expect(sender.sent[0]?.subject).toContain(title);
      expect(sender.sent[0]?.text).toContain('Не переказуйте гроші самостійно');
      expect(sender.sent[0]?.text).toContain(formatMoney(45_000, 'UAH', 'uk'));
    });

    it('alerts staff to a waybill Nova Poshta may hold (ADR 0020)', async () => {
      const order = await placed();
      const shipmentId = randomUUID();

      await new ShipmentNeedsCheckAlertJob(alerts()).handle(
        envelope('shipment.needs_check', shipmentId, {
          shipmentId,
          orderId: order.orderId,
          reason: 'claim_lost' as const,
          waybillNumber: '20600000000123',
        }),
      );

      expect(sender.sent[0]?.subject).toContain('Перевірте накладну в кабінеті Нової пошти');
      expect(sender.sent[0]?.text).toContain('Зайва накладна: 20600000000123');
    });

    it.each([
      ['refused', 'Нова пошта не прийняла дані'],
      ['gave_up', 'Нова пошта не відповідала добу'],
    ] as const)('alerts to a waybill not created (%s), naming the order (#470)', async (...it) => {
      const [reason, words] = it;
      const { orderId } = await placed();
      const [row] = await database.db.select().from(orders).where(eq(orders.id, orderId));
      const shipmentId = randomUUID();

      await new ShipmentFailedAlertJob(alerts()).handle(
        envelope('shipment.failed', shipmentId, { shipmentId, orderId, reason }),
      );

      expect(sender.sent).toHaveLength(1);
      expect(sender.sent[0]?.subject).toBe(
        `[Магазин] Накладну не створено: замовлення №${String(row?.number)}`,
      );
      expect(sender.sent[0]?.text).toContain(words);
    });

    it('alerts to a lost parcel, and to one no longer tracked, naming the order (#433 R2)', async () => {
      const { orderId } = await placed();
      const [row] = await database.db.select().from(orders).where(eq(orders.id, orderId));
      const shipmentId = randomUUID();

      await new ParcelLostAlertJob(alerts()).handle(
        envelope('shipment.lost', shipmentId, { shipmentId, orderId, carrierStatusCode: '124' }),
      );
      for (const reason of ['too_long', 'waybill_gone'] as const) {
        await new TrackingStoppedAlertJob(alerts()).handle(
          envelope('shipment.tracking_stopped', shipmentId, { shipmentId, orderId, reason }),
        );
      }

      const number = String(row?.number);
      expect(sender.sent.map((email) => email.subject)).toEqual([
        `[Магазин] Нова пошта втратила посилку: замовлення №${number}`,
        `[Магазин] Магазин більше не відстежує посилку: замовлення №${number}`,
        `[Магазин] Магазин більше не відстежує посилку: замовлення №${number}`,
      ]);
      expect(sender.sent[1]?.text).toContain('понад 60 днів');
      expect(sender.sent[2]?.text).toContain('не знаходить накладну');
      for (const email of sender.sent) expect(email.text).toContain('«Закрити посилку»');
    });

    it('sends no alert without STAFF_ALERT_EMAIL', async () => {
      const order = await placed();
      const quiet = new StaffAlerts(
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
        app.get(OrdersService),
      );

      await new FiscalReceiptFailedAlertJob(quiet, app.get(PaymentsService)).handle(
        envelope('fiscal_receipt.failed', randomUUID(), {
          receiptId: randomUUID(),
          orderId: order.orderId,
          kind: 'return' as const,
          reason: 'ERROR',
        }),
      );

      expect(sender.sent).toEqual([]);
    });
  });
});
