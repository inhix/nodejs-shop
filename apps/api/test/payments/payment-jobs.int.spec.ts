import { createSign, generateKeyPairSync, randomUUID } from 'node:crypto';

import { Logger } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { eq } from 'drizzle-orm';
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
import { PaymentsService } from '../../src/payments/payments.service.js';
import { outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { gate, waitForLockWaiters } from '../support/locks.js';
import { startMigratedDatabase } from '../support/postgres.js';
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
    database = await startMigratedDatabase();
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
    reconciliation = new PaymentReconciliationJob(paymentsService);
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
          customer: { email: 'olena@example.com', phone: '+380501234567', name: 'Олена' },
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
    options: { status?: PaymentStatus; ref?: string | null; ageMs?: number; expiresAt?: Date } = {},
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

    it('a payment and the expiry racing: exactly one wins', async () => {
      // The webhook's transaction holds the order row; expiry has to wait for it, then finds
      // the order paid and leaves the stock reserved for shipping. Past the grace period, so
      // expiry really competes for the order.
      const variantId = await variant(1);
      const order = await cardOrder(variantId, ago(EXPIRY_GRACE_MS + MINUTE_MS));
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let locked: () => void = () => undefined;
      const isLocked = new Promise<void>((resolve) => {
        locked = resolve;
      });
      const webhook = database.db.transaction(async (tx) => {
        await tx.select().from(orders).where(eq(orders.id, order)).for('update');
        locked();
        await held;
        await tx
          .update(orders)
          .set({ status: 'paid', paymentDueAt: null })
          .where(eq(orders.id, order));
      });
      await isLocked;
      const expiring = expiry.handle();
      await new Promise((resolve) => setTimeout(resolve, 200));
      release();
      await Promise.all([webhook, expiring]);

      expect(await orderStatus(order)).toBe('paid');
      expect(await stock(variantId)).toEqual({ onHand: 1, reserved: 1 });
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
      const done = await attempt(order, { status: 'failed' });

      await reconciliation.handle();

      expect(statusCalls).not.toContain(fresh.providerRef);
      expect(statusCalls).not.toContain(done.providerRef);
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
});
