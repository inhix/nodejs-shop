import { createSign, generateKeyPairSync, randomUUID } from 'node:crypto';

import { Logger } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { and, eq, inArray } from 'drizzle-orm';
import { http, HttpResponse } from 'msw/http';
import { setupServer } from 'msw/node';
import type { SetupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { categories, products, productVariants } from '../../src/catalog/catalog.schema.js';
import { EXPIRY_GRACE_MS, OrderExpiryJob } from '../../src/checkout/order-expiry.job.js';
import { parseConfig } from '../../src/config/config.js';
import { DRIZZLE } from '../../src/database/database.module.js';
import type { Database } from '../../src/database/drizzle.js';
import { inventoryReservations, stockLevels } from '../../src/inventory/inventory.schema.js';
import { InventoryService } from '../../src/inventory/inventory.service.js';
import { orders } from '../../src/orders/orders.schema.js';
import { OrdersService } from '../../src/orders/orders.service.js';
import { PaymentReconciliationJob } from '../../src/payments/payment-reconciliation.job.js';
import { paymentEvents, payments } from '../../src/payments/payments.schema.js';
import { PaymentsService, RECONCILE_BATCH } from '../../src/payments/payments.service.js';
import { RefundsService } from '../../src/payments/refunds.service.js';
import { outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { hashSecretToken, newSecretToken } from '../../src/platform/secret-token.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { gate, waitForLockWaiters } from '../support/locks.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

const MONOBANK = 'https://monobank.test';
const TOTAL = 125_000;
const MINUTE_MS = 60_000;

type PaymentStatus = 'created' | 'processing' | 'succeeded' | 'failed' | 'expired';

describe('order expiry and payment reconciliation (real Postgres, fake monobank)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let monobank: SetupServer;
  let expiry: OrderExpiryJob;
  let reconciliation: PaymentReconciliationJob;
  const statusCalls: string[] = [];
  /** What monobank's `invoice/status` answers for each invoice; tests set it. */
  const statusReplies = new Map<string, () => Response>();
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });

  beforeAll(async () => {
    database = await createTestDatabase();
    monobank = setupServer(
      http.get(`${MONOBANK}/api/merchant/invoice/status`, ({ request }) => {
        const invoiceId = new URL(request.url).searchParams.get('invoiceId') ?? '';
        statusCalls.push(invoiceId);
        const reply = statusReplies.get(invoiceId);
        return reply === undefined
          ? HttpResponse.json({ errCode: 'NOT_FOUND' }, { status: 404 })
          : reply();
      }),
      http.get(`${MONOBANK}/api/merchant/pubkey`, () =>
        HttpResponse.json({
          key: Buffer.from(publicKey.export({ type: 'spki', format: 'pem' })).toString('base64'),
        }),
      ),
    );
    monobank.listen({ onUnhandledFrame: 'error' });
    app = await createApp(
      parseConfig({
        ...UNUSED_STORAGE,
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        DATABASE_URL: database.url,
        REDIS_URL: 'redis://127.0.0.1:1',
        CARD_PAYMENT_PROVIDERS: 'monobank',
        MONOBANK_TOKEN: 'test-merchant-token',
        MONOBANK_API_URL: MONOBANK,
        PUBLIC_API_URL: 'https://api.shop.test',
        STOREFRONT_URL: 'https://shop.test',
      }),
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    const paymentsService = app.get(PaymentsService);
    expiry = new OrderExpiryJob(
      app.get<Database>(DRIZZLE),
      app.get(OrdersService),
      app.get(InventoryService),
      paymentsService,
    );
    reconciliation = new PaymentReconciliationJob(paymentsService, app.get(RefundsService));
  });

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    statusCalls.length = 0;
    statusReplies.clear();
  });

  afterAll(async () => {
    monobank.close();
    await app.close();
    await database.stop();
  });

  /** A variant with `onHand` in stock. */
  async function variant(onHand = 5): Promise<string> {
    const [category] = await database.db
      .insert(categories)
      .values({ slug: `cat-${randomUUID()}`, name: { uk: 'Взуття' } })
      .returning();
    const [product] = await database.db
      .insert(products)
      .values({ categoryId: category?.id ?? '', slug: `p-${randomUUID()}`, name: { uk: 'Кеди' } })
      .returning();
    const [row] = await database.db
      .insert(productVariants)
      .values({ productId: product?.id ?? '', sku: `SKU-${randomUUID()}`, priceAmount: TOTAL })
      .returning();
    const variantId = row?.id ?? '';
    await database.db
      .insert(stockLevels)
      .values({ variantId, onHand })
      .onConflictDoUpdate({ target: stockLevels.variantId, set: { onHand } });
    return variantId;
  }

  /** A card order for one item of `variantId`, reserved, due at `dueAt`. */
  async function cardOrder(variantId: string, dueAt: Date): Promise<string> {
    return database.db.transaction(async (tx) => {
      const placed = await app.get(OrdersService).placeOrder(
        {
          userId: null,
          paymentMethod: 'card',
          customer: {
            email: 'olena@example.com',
            phone: '+380501234567',
            lastName: 'Коваль',
            firstName: 'Олена',
            paternalName: null,
          },
          locale: 'uk',
          lines: [
            {
              variantId,
              productName: { uk: 'Кеди' },
              sku: 'SNK',
              attributes: {},
              unitPriceAmount: TOTAL,
              quantity: 1,
            },
          ],
          discountAmount: 0,
          shippingAmount: 0,
          paymentDueAt: dueAt,
        },
        tx,
      );
      await app.get(InventoryService).reserve(placed.id, [{ variantId, quantity: 1 }], tx);
      return placed.id;
    });
  }

  /** A monobank attempt for `orderId`, started `ageMs` ago. */
  async function attempt(
    orderId: string,
    options: {
      status?: PaymentStatus;
      ref?: string | null;
      ageMs?: number;
      expiresAt?: Date;
      failureReason?: string;
      providerModifiedAt?: Date;
    } = {},
  ) {
    const createdAt = new Date(Date.now() - (options.ageMs ?? 3 * MINUTE_MS));
    const [row] = await database.db
      .insert(payments)
      .values({
        orderId,
        method: 'card',
        provider: 'monobank',
        providerRef: options.ref === undefined ? `inv-${randomUUID()}` : options.ref,
        status: options.status ?? 'created',
        amount: TOTAL,
        currency: 'UAH',
        idempotencyKey: randomUUID(),
        expiresAt: options.expiresAt ?? new Date(Date.now() + 20 * MINUTE_MS),
        failureReason: options.failureReason ?? null,
        providerModifiedAt: options.providerModifiedAt ?? null,
        createdAt,
        updatedAt: createdAt,
      })
      .returning();
    if (row === undefined) throw new Error('attempt not inserted');
    return row;
  }

  /** monobank's answer for an invoice, as `invoice/status` (and the webhook) sends it. */
  function monobankSays(
    invoiceId: string,
    status: string,
    modifiedDate: string,
    extra: Record<string, unknown> = {},
  ) {
    const body = { invoiceId, status, amount: TOTAL, ccy: 980, modifiedDate, ...extra };
    statusReplies.set(invoiceId, () => HttpResponse.json(body));
    return JSON.stringify(body);
  }

  async function orderStatus(orderId: string) {
    const [row] = await database.db
      .select({ status: orders.status })
      .from(orders)
      .where(eq(orders.id, orderId));
    return row?.status;
  }

  async function stock(variantId: string) {
    const [row] = await database.db
      .select({ onHand: stockLevels.onHand, reserved: stockLevels.reserved })
      .from(stockLevels)
      .where(eq(stockLevels.variantId, variantId));
    return row;
  }

  async function payment(id: string) {
    const [row] = await database.db.select().from(payments).where(eq(payments.id, id));
    return row;
  }

  const ago = (ms: number) => new Date(Date.now() - ms);

  describe('expiry', () => {
    it('cancels an unpaid order past its deadline and gives its stock back', async () => {
      const variantId = await variant(3);
      const late = await cardOrder(variantId, ago(MINUTE_MS));
      const onTime = await cardOrder(variantId, new Date(Date.now() + 10 * MINUTE_MS));
      expect(await stock(variantId)).toEqual({ onHand: 3, reserved: 2 });

      await expiry.handle();

      expect(await orderStatus(late)).toBe('cancelled');
      expect(await orderStatus(onTime)).toBe('pending_payment');
      expect(await stock(variantId)).toEqual({ onHand: 3, reserved: 1 });
      const reservations = await database.db
        .select({ status: inventoryReservations.status })
        .from(inventoryReservations)
        .where(eq(inventoryReservations.orderId, late));
      expect(reservations).toEqual([{ status: 'released' }]);
      const events = await database.db
        .select({ type: outboxEvents.eventType })
        .from(outboxEvents)
        .where(eq(outboxEvents.aggregateId, late));
      expect(events.map((event) => event.type)).toContain('order.cancelled');
    });

    it('a second run changes nothing', async () => {
      const variantId = await variant(2);
      const order = await cardOrder(variantId, ago(MINUTE_MS));
      await expiry.handle();

      await expiry.handle();

      expect(await orderStatus(order)).toBe('cancelled');
      expect(await stock(variantId)).toEqual({ onHand: 2, reserved: 0 });
    });

    it('waits while the customer is paying, for at most the grace period', async () => {
      const variantId = await variant(2);
      const paying = await cardOrder(variantId, ago(MINUTE_MS));
      const tooLong = await cardOrder(variantId, ago(EXPIRY_GRACE_MS + MINUTE_MS));
      await attempt(paying, { status: 'processing' });
      await attempt(tooLong, { status: 'processing' });

      await expiry.handle();

      expect(await orderStatus(paying)).toBe('pending_payment');
      expect(await orderStatus(tooLong)).toBe('cancelled');
    });

    it('an attempt that is only created does not hold the order', async () => {
      const variantId = await variant(1);
      const order = await cardOrder(variantId, ago(MINUTE_MS));
      await attempt(order, { status: 'created' });

      await expiry.handle();

      expect(await orderStatus(order)).toBe('cancelled');
    });

    it('pages through more orders than one batch', async () => {
      const variantId = await variant(150);
      const due = await Promise.all(
        Array.from({ length: 120 }, (_, index) => cardOrder(variantId, ago(MINUTE_MS + index))),
      );

      await expiry.handle();

      const statuses = await Promise.all(due.map(orderStatus));
      expect(new Set(statuses)).toEqual(new Set(['cancelled']));
      expect((await stock(variantId))?.reserved).toBe(0);
    });

    it('takes turns with a payment attempt being started for the order (T5)', async () => {
      // A new attempt holds the per-order lock while it checks the order and inserts the
      // attempt; expiry must not cancel the order in between.
      const variantId = await variant(1);
      const order = await cardOrder(variantId, ago(EXPIRY_GRACE_MS + MINUTE_MS));
      const held = gate();
      const locked = gate();
      const attempt = database.db.transaction(async (tx) => {
        await app.get(PaymentsService).lockOrderPayments(order, tx);
        locked.open();
        await held.opened;
      });
      await locked.opened;

      const expiring = expiry.handle();
      await waitForLockWaiters(database.db);
      expect(await orderStatus(order)).toBe('pending_payment');
      held.open();
      await Promise.all([attempt, expiring]);

      expect(await orderStatus(order)).toBe('cancelled');
    });

    it('one order that cannot be expired does not hold the others (#198 L9)', async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const variantId = await variant(3);
      // Oldest first: the failing one is the first the run reaches.
      const stuck = await cardOrder(variantId, ago(3 * EXPIRY_GRACE_MS));
      const second = await cardOrder(variantId, ago(2 * EXPIRY_GRACE_MS));
      const third = await cardOrder(variantId, ago(EXPIRY_GRACE_MS + MINUTE_MS));
      const release = app.get(InventoryService).release.bind(app.get(InventoryService));
      vi.spyOn(app.get(InventoryService), 'release').mockImplementation((orderId, tx) =>
        orderId === stuck ? Promise.reject(new Error('lock timeout')) : release(orderId, tx),
      );

      await expiry.handle();

      expect(await orderStatus(stuck)).toBe('pending_payment');
      expect(await orderStatus(second)).toBe('cancelled');
      expect(await orderStatus(third)).toBe('cancelled');
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ orderId: stuck }),
        'Could not expire an order',
      );
    });

    it.each(['webhook', 'expiry'] as const)(
      'a payment and the expiry racing, %s first: exactly one wins (#198 TL1)',
      async (first) => {
        // The real webhook path (`applyUpdate`, `settle`) against the real expiry job. The test
        // holds the order row until both are queued on it, in a known order.
        const variantId = await variant(1);
        const order = await cardOrder(variantId, ago(EXPIRY_GRACE_MS + MINUTE_MS));
        const paying = await attempt(order, { status: 'processing' });
        const held = gate();
        const locked = gate();
        const holder = database.db.transaction(async (tx) => {
          await tx.select().from(orders).where(eq(orders.id, order)).for('update');
          locked.open();
          await held.opened;
        });
        await locked.opened;
        const webhook = () =>
          app.get(PaymentsService).applyUpdate({
            provider: 'monobank',
            providerRef: paying.providerRef ?? '',
            status: 'succeeded',
            modifiedAt: new Date(),
            amount: TOTAL,
            currency: 'UAH',
            failureReason: null,
            dedupKey: randomUUID(),
            payload: {},
          });

        const racers: Promise<unknown>[] = [];
        racers.push(first === 'webhook' ? webhook() : expiry.handle());
        await waitForLockWaiters(database.db, 1);
        racers.push(first === 'webhook' ? expiry.handle() : webhook());
        await waitForLockWaiters(database.db, 2);
        held.open();
        await Promise.all([holder, ...racers]);

        if (first === 'webhook') {
          expect(await orderStatus(order)).toBe('paid');
          expect(await stock(variantId)).toEqual({ onHand: 1, reserved: 1 });
          expect(await payment(paying.id)).toMatchObject({
            status: 'succeeded',
            excessReason: null,
          });
        } else {
          // Expiry cancelled the order first: the money it could not use goes back (ADR 0019).
          expect(await orderStatus(order)).toBe('cancelled');
          expect(await stock(variantId)).toEqual({ onHand: 1, reserved: 0 });
          expect(await payment(paying.id)).toMatchObject({
            status: 'succeeded',
            excessReason: 'order_not_payable',
          });
        }
      },
    );

    it('a declined attempt paid on its still-open page is found and pays the order (#198 L4)', async () => {
      const variantId = await variant(1);
      const order = await cardOrder(variantId, new Date(Date.now() + 10 * MINUTE_MS));
      const declined = await attempt(order, { status: 'failed', failureReason: '59' });
      monobankSays(declined.providerRef ?? '', 'success', '2026-12-10T10:07:00Z');

      await reconciliation.handle();

      expect(await payment(declined.id)).toMatchObject({
        status: 'succeeded',
        failureReason: null,
        excessReason: null,
      });
      expect(await orderStatus(order)).toBe('paid');
    });
  });

  describe('reconciliation', () => {
    it('finds a success whose webhook was lost and pays the order', async () => {
      const variantId = await variant(1);
      const order = await cardOrder(variantId, new Date(Date.now() + 10 * MINUTE_MS));
      const lost = await attempt(order, { status: 'processing' });
      monobankSays(lost.providerRef ?? '', 'success', '2026-12-10T10:05:00Z');

      await reconciliation.handle();

      expect(await payment(lost.id)).toMatchObject({ status: 'succeeded', excessReason: null });
      expect(await orderStatus(order)).toBe('paid');
    });

    it('learns that an invoice expired (monobank sends no webhook for that)', async () => {
      const variantId = await variant(1);
      const order = await cardOrder(variantId, new Date(Date.now() + 10 * MINUTE_MS));
      const open = await attempt(order);
      monobankSays(open.providerRef ?? '', 'expired', '2026-12-10T10:30:00Z');

      await reconciliation.handle();

      expect((await payment(open.id))?.status).toBe('expired');
      expect(await orderStatus(order)).toBe('pending_payment');
    });

    it('a late payment on an order that expired meanwhile is flagged to go back', async () => {
      const variantId = await variant(1);
      const order = await cardOrder(variantId, ago(MINUTE_MS));
      const late = await attempt(order);
      await expiry.handle();
      expect(await orderStatus(order)).toBe('cancelled');
      monobankSays(late.providerRef ?? '', 'success', '2026-12-10T10:05:00Z');

      await reconciliation.handle();

      expect(await payment(late.id)).toMatchObject({
        status: 'succeeded',
        excessReason: 'order_not_payable',
      });
      expect(await orderStatus(order)).toBe('cancelled');
    });

    it('leaves attempts younger than 2 minutes and finished ones alone', async () => {
      const variantId = await variant(2);
      const order = await cardOrder(variantId, new Date(Date.now() + 10 * MINUTE_MS));
      const fresh = await attempt(order, { ageMs: MINUTE_MS });
      const paid = await attempt(order, { status: 'succeeded' });
      const expired = await attempt(order, { status: 'expired' });

      await reconciliation.handle();

      expect(statusCalls).not.toContain(fresh.providerRef);
      expect(statusCalls).not.toContain(paid.providerRef);
      expect(statusCalls).not.toContain(expired.providerRef);
    });

    it('survives a monobank outage and finds the payment on the next run', async () => {
      const variantId = await variant(2);
      const order = await cardOrder(variantId, new Date(Date.now() + 10 * MINUTE_MS));
      const open = await attempt(order, { status: 'processing' });
      const ref = open.providerRef ?? '';
      const other = await attempt(
        await cardOrder(variantId, new Date(Date.now() + 10 * MINUTE_MS)),
        { status: 'processing' },
      );
      statusReplies.set(ref, () => HttpResponse.json({ errCode: 'INTERNAL' }, { status: 500 }));
      monobankSays(other.providerRef ?? '', 'failure', '2026-12-10T10:01:00Z', { errCode: '59' });
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

      await reconciliation.handle();

      // The outage skipped only that attempt; the next one was still checked.
      expect((await payment(open.id))?.status).toBe('processing');
      expect((await payment(other.id))?.status).toBe('failed');
      expect(warn).toHaveBeenCalled();
      expect(statusCalls.filter((call) => call === ref)).toHaveLength(1);

      monobankSays(ref, 'success', '2026-12-10T10:05:00Z');
      await reconciliation.handle();

      expect((await payment(open.id))?.status).toBe('succeeded');
      expect(await orderStatus(order)).toBe('paid');
    });

    it('a webhook after reconciliation applied the same change is a harmless repeat', async () => {
      const variantId = await variant(1);
      const order = await cardOrder(variantId, new Date(Date.now() + 10 * MINUTE_MS));
      const open = await attempt(order, { status: 'processing' });
      const body = monobankSays(open.providerRef ?? '', 'success', '2026-12-10T10:05:00Z');
      await reconciliation.handle();

      const webhook = await app.inject({
        method: 'POST',
        url: '/webhooks/monobank',
        headers: {
          'content-type': 'application/json',
          'x-sign': createSign('SHA256').update(body).sign(privateKey).toString('base64'),
        },
        payload: body,
      });

      expect(webhook.statusCode).toBe(200);
      const events = await database.db
        .select()
        .from(paymentEvents)
        .where(eq(paymentEvents.paymentId, open.id));
      expect(events).toHaveLength(1);
      const outbox = await database.db
        .select({ type: outboxEvents.eventType })
        .from(outboxEvents)
        .where(eq(outboxEvents.aggregateId, open.id));
      expect(outbox).toEqual([{ type: 'payment.succeeded' }]);
    });

    it('does not trust a status answer about another invoice (#181 T6)', async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const variantId = await variant(1);
      const order = await cardOrder(variantId, new Date(Date.now() + 10 * MINUTE_MS));
      const open = await attempt(order, { status: 'processing' });
      statusReplies.set(open.providerRef ?? '', () =>
        HttpResponse.json({
          invoiceId: 'someone-elses-invoice',
          status: 'success',
          amount: TOTAL,
          ccy: 980,
          modifiedDate: '2026-12-10T10:05:00Z',
        }),
      );

      await reconciliation.handle();

      expect((await payment(open.id))?.status).toBe('processing');
      expect(await orderStatus(order)).toBe('pending_payment');
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ paymentId: open.id }),
        'Payment status check failed',
      );
    });

    it('finds a payment made on a retired attempt’s page while that page was open (G2)', async () => {
      const variantId = await variant(1);
      const order = await cardOrder(variantId, new Date(Date.now() + 10 * MINUTE_MS));
      const retired = await attempt(order, { status: 'failed', failureReason: 'replaced' });
      monobankSays(retired.providerRef ?? '', 'success', '2026-12-10T10:05:00Z');

      await reconciliation.handle();

      expect(await payment(retired.id)).toMatchObject({
        status: 'succeeded',
        failureReason: null,
        excessReason: null,
      });
      expect(await orderStatus(order)).toBe('paid');
    });

    it('asks about a retired or declined attempt until 10 minutes after its page closed, then stops (G2, #198 L4)', async () => {
      const variantId = await variant(1);
      const order = await cardOrder(variantId, new Date(Date.now() + 10 * MINUTE_MS));
      const recent = await attempt(order, {
        status: 'failed',
        failureReason: 'order_cancelled',
        expiresAt: ago(9 * MINUTE_MS),
      });
      const old = await attempt(order, {
        status: 'failed',
        failureReason: 'switched_to_cod',
        expiresAt: ago(11 * MINUTE_MS),
      });
      // Declined while its page was still open: asked about too (#198 L4); long closed: not.
      const declined = await attempt(order, { status: 'failed', failureReason: 'card_declined' });
      const declinedLongAgo = await attempt(order, {
        status: 'failed',
        failureReason: 'card_declined',
        expiresAt: ago(11 * MINUTE_MS),
      });

      await reconciliation.handle();

      expect(statusCalls).toContain(recent.providerRef);
      expect(statusCalls).not.toContain(old.providerRef);
      expect(statusCalls).toContain(declined.providerRef);
      expect(statusCalls).not.toContain(declinedLongAgo.providerRef);
    });

    it.each(['processing', 'expired'])(
      'a retired attempt reported %s stays failed, so it blocks nothing (J4)',
      async (status) => {
        const variantId = await variant(1);
        const order = await cardOrder(variantId, new Date(Date.now() + 10 * MINUTE_MS));
        const retired = await attempt(order, { status: 'failed', failureReason: 'replaced' });
        monobankSays(retired.providerRef ?? '', status, '2026-12-10T10:05:00Z');

        await reconciliation.handle();

        expect(await payment(retired.id)).toMatchObject({
          status: 'failed',
          failureReason: 'replaced',
        });
        const events = await database.db
          .select({ outcome: paymentEvents.outcome })
          .from(paymentEvents)
          .where(eq(paymentEvents.paymentId, retired.id));
        expect(events).toEqual([{ outcome: 'ignored' }]);
      },
    );

    it.each([
      ['success', 'applied', 'succeeded'],
      ['processing', 'stale', 'processing'],
    ] as const)(
      'an update in the same second as the last one: %s is %s (G3)',
      async (status, outcome, after) => {
        // monobank's times are to the second: `processing` and `success` can share one.
        const variantId = await variant(1);
        const order = await cardOrder(variantId, new Date(Date.now() + 10 * MINUTE_MS));
        const open = await attempt(order, {
          status: 'processing',
          providerModifiedAt: new Date('2026-12-10T10:05:00Z'),
        });
        monobankSays(open.providerRef ?? '', status, '2026-12-10T10:05:00Z');

        await reconciliation.handle();

        expect((await payment(open.id))?.status).toBe(after);
        const events = await database.db
          .select({ outcome: paymentEvents.outcome })
          .from(paymentEvents)
          .where(eq(paymentEvents.paymentId, open.id));
        expect(events).toEqual([{ outcome }]);
      },
    );

    it('checks every open attempt, however many older ones fail their check (G5)', async () => {
      vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const variantId = await variant(1);
      const order = await cardOrder(variantId, new Date(Date.now() + 10 * MINUTE_MS));
      // Older than any other test's attempts, and monobank answers 404 for each of them.
      const stuck = [];
      for (let i = 0; i < RECONCILE_BATCH + 5; i += 1) {
        stuck.push(await attempt(order, { ageMs: 60 * MINUTE_MS }));
      }
      const newer = await attempt(order, { status: 'processing' });
      monobankSays(newer.providerRef ?? '', 'success', '2026-12-10T10:05:00Z');

      try {
        await reconciliation.handle();

        expect((await payment(newer.id))?.status).toBe('succeeded');
      } finally {
        // Keep later tests' passes short. Only the ones still open: a finished attempt cannot
        // become expired (payment-status-rules.ts, enforced by the database).
        await database.db
          .update(payments)
          .set({ status: 'expired' })
          .where(
            and(
              inArray(
                payments.id,
                stuck.map((row) => row.id),
              ),
              inArray(payments.status, ['created', 'processing']),
            ),
          );
      }
    });

    it('tells the outbox when an invoice expired or was never confirmed (#185 J12)', async () => {
      const variantId = await variant(2);
      const order = await cardOrder(variantId, new Date(Date.now() + 10 * MINUTE_MS));
      const expiring = await attempt(order);
      monobankSays(expiring.providerRef ?? '', 'expired', '2026-12-10T10:30:00Z');
      const unconfirmed = await attempt(order, { ref: null, expiresAt: ago(MINUTE_MS) });

      await reconciliation.handle();

      const eventsOf = async (paymentId: string) =>
        (
          await database.db
            .select({ type: outboxEvents.eventType, payload: outboxEvents.payload })
            .from(outboxEvents)
            .where(eq(outboxEvents.aggregateId, paymentId))
        ).map((event) => [
          event.type,
          (event.payload as { failureReason: string | null }).failureReason,
        ]);
      expect(await eventsOf(expiring.id)).toEqual([['payment.expired', null]]);
      expect(await eventsOf(unconfirmed.id)).toEqual([['payment.failed', 'no_invoice']]);
    });

    it('fails an attempt monobank never confirmed, once its invoice would have closed', async () => {
      const variantId = await variant(2);
      const order = await cardOrder(variantId, new Date(Date.now() + 10 * MINUTE_MS));
      const closed = await attempt(order, { ref: null, expiresAt: ago(MINUTE_MS) });
      const stillOpen = await attempt(order, {
        ref: null,
        expiresAt: new Date(Date.now() + MINUTE_MS),
      });

      await reconciliation.handle();

      expect(await payment(closed.id)).toMatchObject({
        status: 'failed',
        failureReason: 'no_invoice',
      });
      expect((await payment(stillOpen.id))?.status).toBe('created');
      // Nothing to ask monobank about without an invoice ID.
      expect(statusCalls.filter((call) => call === '' || call === 'null')).toEqual([]);
    });
  });

  describe('time budgets and stuck attempts (#228)', () => {
    const service = () => app.get(PaymentsService);

    /**
     * Earlier tests leave attempts that would take turns with these: close them, so a pass checks
     * only this test's attempts, and finish one full pass so the next one starts from the top.
     */
    async function onlyTheseTakeTurns() {
      await database.db
        .update(payments)
        .set({ status: 'expired' })
        .where(inArray(payments.status, ['created', 'processing']));
      await database.db
        .update(payments)
        .set({ expiresAt: new Date(0) })
        .where(eq(payments.status, 'failed'));
      await service().reconcileOpenAttempts(new Date());
      statusCalls.length = 0;
    }

    it('reports an attempt still open an hour after its page closed, and only that one (V2)', async () => {
      const errors = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const variantId = await variant(2);
      const order = await cardOrder(variantId, new Date(Date.now() + 10 * MINUTE_MS));
      const stuck = await attempt(order, {
        ageMs: 2 * 60 * MINUTE_MS,
        expiresAt: ago(61 * MINUTE_MS),
      });
      const recent = await attempt(order, {
        ageMs: 2 * 60 * MINUTE_MS,
        expiresAt: ago(59 * MINUTE_MS),
      });

      const summary = await service().reconcileOpenAttempts(new Date());

      const reported = errors.mock.calls
        .filter(
          ([, message]) => message === 'Payment attempt still open an hour after its page closed',
        )
        .map(([context]) => (context as { paymentId: string }).paymentId);
      expect(reported).toContain(stuck.id);
      expect(reported).not.toContain(recent.id);
      expect(summary.stuck).toBeGreaterThanOrEqual(1);
      // Reported, never changed: only a person or the provider closes it.
      expect((await payment(stuck.id))?.status).toBe('created');
    });

    it('a pass out of time stops, and the next continues after the last one checked (B2)', async () => {
      await onlyTheseTakeTurns();
      const variantId = await variant(3);
      const order = await cardOrder(variantId, new Date(Date.now() + 10 * MINUTE_MS));
      const first = await attempt(order);
      const second = await attempt(order);
      const third = await attempt(order);
      const refs = [first, second, third].map((row) => row.providerRef ?? '');

      // No time at all: each pass still checks one, so it always makes progress.
      const checkedPerPass: string[][] = [];
      for (let pass = 0; pass < 4; pass += 1) {
        statusCalls.length = 0;
        const summary = await service().reconcileOpenAttempts(new Date(), 0);
        checkedPerPass.push([...statusCalls]);
        expect(summary.stopped).toBe(true);
      }
      expect(checkedPerPass).toEqual([[refs[0]], [refs[1]], [refs[2]], [refs[0]]]);

      // With time to spare, one pass checks them all and finishes the round.
      statusCalls.length = 0;
      const summary = await service().reconcileOpenAttempts(new Date());
      expect([...statusCalls].sort()).toEqual([...refs].sort());
      expect(summary.stopped).toBe(false);
    });

    it('the expiry job stops once out of time, and the next run continues (B2)', async () => {
      const variantId = await variant(2);
      // Long overdue, so these come before anything earlier tests left due.
      const earlier = await cardOrder(variantId, ago(3 * 24 * 60 * MINUTE_MS));
      const later = await cardOrder(variantId, ago(2 * 24 * 60 * MINUTE_MS));

      await expiry.run(new Date(), 0);
      expect([await orderStatus(earlier), await orderStatus(later)]).toEqual([
        'cancelled',
        'pending_payment',
      ]);

      await expiry.run(new Date(), 0);
      expect(await orderStatus(later)).toBe('cancelled');
    });
  });

  describe('a provider no longer offered, or with no credentials here (#181 G4, #185 J3)', () => {
    /** Another API process on the same database, with its own payment settings. */
    async function processWith(settings: Record<string, string>): Promise<NestFastifyApplication> {
      const other = await createApp(
        parseConfig({
          ...UNUSED_STORAGE,
          NODE_ENV: 'test',
          LOG_LEVEL: 'silent',
          DATABASE_URL: database.url,
          REDIS_URL: 'redis://127.0.0.1:1',
          MONOBANK_API_URL: MONOBANK,
          PUBLIC_API_URL: 'https://api.shop.test',
          STOREFRONT_URL: 'https://shop.test',
          ...settings,
        }),
      );
      await other.init();
      await other.getHttpAdapter().getInstance().ready();
      return other;
    }

    it('still takes its webhooks and reconciles its attempts, but starts no new ones', async () => {
      const other = await processWith({
        CARD_PAYMENT_PROVIDERS: '',
        MONOBANK_TOKEN: 'test-merchant-token',
      });
      try {
        const variantId = await variant(3);
        const first = await cardOrder(variantId, new Date(Date.now() + 10 * MINUTE_MS));
        const second = await cardOrder(variantId, new Date(Date.now() + 10 * MINUTE_MS));
        const byWebhook = await attempt(first, { status: 'processing' });
        const byCheck = await attempt(second, { status: 'processing' });
        const body = monobankSays(byWebhook.providerRef ?? '', 'success', '2026-12-10T10:05:00Z');
        monobankSays(byCheck.providerRef ?? '', 'success', '2026-12-10T10:05:00Z');

        const webhook = await other.inject({
          method: 'POST',
          url: '/webhooks/monobank',
          headers: {
            'content-type': 'application/json',
            'x-sign': createSign('SHA256').update(body).sign(privateKey).toString('base64'),
          },
          payload: body,
        });
        await other.get(PaymentsService).reconcileOpenAttempts(new Date());

        expect(webhook.statusCode).toBe(200);
        expect((await payment(byWebhook.id))?.status).toBe('succeeded');
        expect((await payment(byCheck.id))?.status).toBe('succeeded');
        const third = await cardOrder(variantId, new Date(Date.now() + 10 * MINUTE_MS));
        // A guest's token for that order, set directly: the API returned it at checkout.
        const token = newSecretToken();
        await database.db
          .update(orders)
          .set({ accessTokenHash: hashSecretToken(token) })
          .where(eq(orders.id, third));
        const fresh = await other.inject({
          method: 'POST',
          url: `/store/orders/${third}/payments`,
          headers: { 'idempotency-key': randomUUID(), 'x-order-token': token },
          payload: { provider: 'monobank' },
        });
        expect(fresh.statusCode).toBe(409);
        expect(fresh.json()).toMatchObject({ code: 'provider_not_enabled' });
        expect(
          await database.db.select().from(payments).where(eq(payments.orderId, third)),
        ).toEqual([]);
      } finally {
        await other.close();
      }
    });

    it('counts and logs as an error an attempt it has no credentials to check (J3)', async () => {
      const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const other = await processWith({ CARD_PAYMENT_PROVIDERS: '' });
      const variantId = await variant(1);
      const order = await cardOrder(variantId, new Date(Date.now() + 10 * MINUTE_MS));
      try {
        const open = await attempt(order, { status: 'processing' });
        monobankSays(open.providerRef ?? '', 'success', '2026-12-10T10:05:00Z');

        const summary = await other.get(PaymentsService).reconcileOpenAttempts(new Date());

        expect(summary.unreachable).toBeGreaterThanOrEqual(1);
        expect(statusCalls).not.toContain(open.providerRef);
        expect(error).toHaveBeenCalledWith(
          { paymentId: open.id, provider: 'monobank' },
          expect.stringContaining('no credentials') as string,
        );
        expect((await payment(open.id))?.status).toBe('processing');
      } finally {
        await other.close();
        // Settled by hand, so the other tests' passes do not pick it up.
        await database.db
          .update(payments)
          .set({ status: 'expired' })
          .where(eq(payments.orderId, order));
      }
    });
  });
});
