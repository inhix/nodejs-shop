import { createHash, randomUUID } from 'node:crypto';

import { Logger } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { paymentAttemptSchema, problemDetailsSchema } from '@shop/contracts';
import { eq } from 'drizzle-orm';
import { http, HttpResponse } from 'msw/http';
import { setupServer } from 'msw/node';
import type { SetupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { categories, products, productVariants } from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { orders } from '../../src/orders/orders.schema.js';
import { OrdersService } from '../../src/orders/orders.service.js';
import type { PlacedOrder } from '../../src/orders/orders.service.js';
import { PaymentReconciliationJob } from '../../src/payments/payment-reconciliation.job.js';
import { paymentEvents, payments, refunds } from '../../src/payments/payments.schema.js';
import { RefundsService } from '../../src/payments/refunds.service.js';
import { PaymentsService } from '../../src/payments/payments.service.js';
import { outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

const LIQPAY = 'https://liqpay.test';
const PUBLIC_KEY = 'sandbox_i0000test';
const PRIVATE_KEY = 'sandbox_private_test_key';
const TOTAL = 250_000;
const MINUTE_MS = 60_000;

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64');
const decode = (data: string) =>
  JSON.parse(Buffer.from(data, 'base64').toString('utf8')) as Record<string, unknown>;
const sign = (data: string, key = PRIVATE_KEY) =>
  createHash('sha3-256')
    .update(key + data + key)
    .digest('base64');

describe('LiqPay (real Postgres, fake LiqPay)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let liqpay: SetupServer;
  let reconciliation: PaymentReconciliationJob;
  let variantId: string;
  const requests: Record<string, unknown>[] = [];
  /** What LiqPay's status API answers per `order_id`; payment_not_found otherwise. */
  const statuses = new Map<string, Record<string, unknown>>();

  beforeAll(async () => {
    database = await createTestDatabase();
    liqpay = setupServer(
      http.post(`${LIQPAY}/api/request`, async ({ request }) => {
        const form = new URLSearchParams(await request.text());
        const data = form.get('data') ?? '';
        if (form.get('signature') !== sign(data)) {
          return HttpResponse.json({ result: 'error', err_code: 'invalid_signature' });
        }
        const params = decode(data);
        requests.push(params);
        const orderId = typeof params.order_id === 'string' ? params.order_id : '';
        return HttpResponse.json(
          statuses.get(orderId) ?? {
            result: 'error',
            status: 'error',
            err_code: 'payment_not_found',
          },
        );
      }),
    );
    liqpay.listen({ onUnhandledFrame: 'error' });
    app = await createApp(
      parseConfig({
        ...UNUSED_STORAGE,
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        DATABASE_URL: database.url,
        REDIS_URL: 'redis://127.0.0.1:1',
        CARD_PAYMENT_PROVIDERS: 'liqpay',
        LIQPAY_PUBLIC_KEY: PUBLIC_KEY,
        LIQPAY_PRIVATE_KEY: PRIVATE_KEY,
        LIQPAY_API_URL: LIQPAY,
        PUBLIC_API_URL: 'https://api.shop.test',
        STOREFRONT_URL: 'https://shop.test',
      }),
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    reconciliation = new PaymentReconciliationJob(
      app.get(PaymentsService),
      app.get(RefundsService),
    );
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
      .values({ productId: product?.id ?? '', sku: `SKU-${randomUUID()}`, priceAmount: TOTAL })
      .returning();
    variantId = variant?.id ?? '';
  });

  afterEach(() => {
    vi.restoreAllMocks();
    requests.length = 0;
    statuses.clear();
  });

  afterAll(async () => {
    liqpay.close();
    await app.close();
    await database.stop();
  });

  function place(): Promise<PlacedOrder> {
    return database.db.transaction((tx) =>
      app.get(OrdersService).placeOrder(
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
          locale: 'en',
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
          paymentDueAt: new Date(Date.now() + 30 * MINUTE_MS),
        },
        tx,
      ),
    );
  }

  /** An order with a LiqPay attempt started through the API; its payment ID. */
  async function liqpayAttempt() {
    const order = await place();
    const response = await app.inject({
      method: 'POST',
      url: `/store/orders/${order.id}/payments`,
      headers: { 'idempotency-key': randomUUID(), 'x-order-token': order.accessToken ?? '' },
      payload: { provider: 'liqpay' },
    });
    expect(response.statusCode).toBe(201);
    return { order, attempt: paymentAttemptSchema.parse(response.json()) };
  }

  let clock = Date.parse('2026-12-10T10:00:00Z');
  /** LiqPay's payment data for our payment, a second later than the previous one. */
  function payment(orderId: string, status: string, extra: Record<string, unknown> = {}) {
    clock += 1_000;
    return {
      public_key: PUBLIC_KEY,
      version: 7,
      action: 'pay',
      order_id: orderId,
      payment_id: 2_496_000 + (clock % 1000),
      status,
      amount: 2500,
      currency: 'UAH',
      create_date: clock - 5_000,
      end_date: clock,
      ...extra,
    };
  }

  /** Posts a callback as LiqPay does: a form with `data` and `signature`. */
  function callback(data: string, signature = sign(data)) {
    return app.inject({
      method: 'POST',
      url: '/webhooks/liqpay',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ data, signature }).toString(),
    });
  }

  async function paymentRow(id: string) {
    const [row] = await database.db.select().from(payments).where(eq(payments.id, id));
    return row;
  }

  async function orderStatus(id: string) {
    const [row] = await database.db
      .select({ status: orders.status })
      .from(orders)
      .where(eq(orders.id, id));
    return row?.status;
  }

  it('starts a payment with a signed checkout form and no call to LiqPay', async () => {
    const { order, attempt } = await liqpayAttempt();

    expect(requests).toEqual([]);
    expect(attempt.action.kind).toBe('form');
    if (attempt.action.kind !== 'form') return;
    expect(attempt.action.action).toBe(`${LIQPAY}/api/3/checkout`);
    const data = attempt.action.fields.data ?? '';
    expect(attempt.action.fields.signature).toBe(sign(data));
    expect(decode(data)).toEqual({
      version: 7,
      public_key: PUBLIC_KEY,
      action: 'pay',
      amount: '2500.00',
      currency: 'UAH',
      description: `Замовлення №${String(order.number)}`,
      order_id: attempt.paymentId,
      expired_date: attempt.expiresAt.slice(0, 19).replace('T', ' '),
      language: 'en',
      // An English order returns to the English page (#310, ADR 0025).
      result_url: `https://shop.test/en/orders/${order.id}?from=bank`,
      server_url: 'https://api.shop.test/webhooks/liqpay',
      // Cards, card wallets and Privat24, never cash, invoices or instalments (#181 Q4, amended).
      paytypes: 'card,apay,gpay,privat24',
    });
    expect(JSON.stringify(attempt)).not.toContain(PRIVATE_KEY);
    expect((await paymentRow(attempt.paymentId))?.providerRef).toBe(attempt.paymentId);
  });

  it('a retired LiqPay page needs no call to remove it: its expired_date closes it (#228)', async () => {
    const { order, attempt } = await liqpayAttempt();
    const response = await app.inject({
      method: 'POST',
      url: `/store/orders/${order.id}/payments`,
      headers: { 'idempotency-key': randomUUID(), 'x-order-token': order.accessToken ?? '' },
      payload: { provider: 'liqpay' },
    });
    expect(response.statusCode).toBe(201);
    expect(await paymentRow(attempt.paymentId)).toMatchObject({
      status: 'failed',
      failureReason: 'replaced',
    });

    expect(await app.get(PaymentsService).removeRetiredInvoice(attempt.paymentId)).toBe('removed');
    // Any request would have reached the mock, which refuses everything unhandled.
    expect(requests).toEqual([]);
  });

  it('a signed success callback pays the order once', async () => {
    const { order, attempt } = await liqpayAttempt();
    const data = encode(payment(attempt.paymentId, 'success'));

    const first = await callback(data);
    const repeat = await callback(data);

    expect([first.statusCode, repeat.statusCode]).toEqual([200, 200]);
    expect(first.json()).toEqual({ received: true });
    expect(await orderStatus(order.id)).toBe('paid');
    expect(await paymentRow(attempt.paymentId)).toMatchObject({
      status: 'succeeded',
      excessReason: null,
    });
    const outbox = await database.db
      .select({ type: outboxEvents.eventType })
      .from(outboxEvents)
      .where(eq(outboxEvents.aggregateId, attempt.paymentId));
    expect(outbox).toEqual([{ type: 'payment.succeeded' }]);
  });

  it('records a success dated before the decline it follows (#484 X2)', async () => {
    const { order, attempt } = await liqpayAttempt();
    const opened = Date.now() - 60_000;
    const declined = payment(attempt.paymentId, 'failure', {
      create_date: opened,
      end_date: opened + 30_000,
    });
    await callback(encode(declined));
    expect((await paymentRow(attempt.paymentId))?.status).toBe('failed');

    // No `end_date`: we fall back to `create_date`, which is older than the decline.
    const success = payment(attempt.paymentId, 'success', {
      create_date: opened,
      end_date: undefined,
    });
    await callback(encode(success));

    expect((await paymentRow(attempt.paymentId))?.status).toBe('succeeded');
    expect(await orderStatus(order.id)).toBe('paid');
    // A decline reported again, newer than that success, changes nothing.
    await callback(encode({ ...declined, end_date: opened + 40_000 }));
    expect((await paymentRow(attempt.paymentId))?.status).toBe('succeeded');
  });

  it('finds a refund made in the cabinet whose callback was lost, a full one only (#472 T8)', async () => {
    const { order, attempt } = await liqpayAttempt();
    await callback(encode(payment(attempt.paymentId, 'success')));
    const look = () => app.get(PaymentsService).findOutsideRefunds(new Date());
    const recorded = () =>
      database.db.select().from(refunds).where(eq(refunds.paymentId, attempt.paymentId));

    // LiqPay does not know the payment, then part of it is refunded, then an unreadable part.
    await look();
    for (const refunded of [0.01, 2499.99, '?']) {
      statuses.set(attempt.paymentId, {
        result: 'ok',
        ...payment(attempt.paymentId, 'reversed', { refund_amount: refunded }),
      });
      await look();
      expect(await recorded()).toEqual([]);
    }

    const reversed = payment(attempt.paymentId, 'reversed', { refund_amount: 2500 });
    statuses.set(attempt.paymentId, { result: 'ok', ...reversed });
    expect(await look()).toMatchObject({ found: 1 });
    await callback(encode(reversed));

    expect(await recorded()).toMatchObject([{ reason: 'manual', status: 'succeeded' }]);
    expect(await orderStatus(order.id)).toBe('paid');
  });

  it('an older update arriving late is stale', async () => {
    const { attempt } = await liqpayAttempt();
    const verifying = encode(payment(attempt.paymentId, '3ds_verify'));
    const success = encode(payment(attempt.paymentId, 'success'));

    await callback(success);
    await callback(verifying);

    expect((await paymentRow(attempt.paymentId))?.status).toBe('succeeded');
    const events = await database.db
      .select({ outcome: paymentEvents.outcome })
      .from(paymentEvents)
      .where(eq(paymentEvents.paymentId, attempt.paymentId));
    expect(events.map((event) => event.outcome).sort()).toEqual(['applied', 'stale']);
  });

  it('reads 7.34-style amounts exactly; a different amount does not pay', async () => {
    const { order, attempt } = await liqpayAttempt();

    await callback(encode(payment(attempt.paymentId, 'success', { amount: 2499.99 })));

    expect(await orderStatus(order.id)).toBe('pending_payment');
    expect((await paymentRow(attempt.paymentId))?.excessReason).toBe('order_not_payable');
  });

  it.each([
    ['another key', (data: string) => sign(data, 'sandbox_someone_else')],
    [
      'SHA-1, as LiqPay’s old samples',
      (data: string) =>
        createHash('sha1')
          .update(PRIVATE_KEY + data + PRIVATE_KEY)
          .digest('base64'),
    ],
    ['garbage', () => 'bm90IGEgc2lnbmF0dXJl'],
  ])('refuses a signature made with %s: 401, nothing stored', async (_name, signatureFor) => {
    const { order, attempt } = await liqpayAttempt();
    const data = encode(payment(attempt.paymentId, 'success'));

    const response = await callback(data, signatureFor(data));

    expect(response.statusCode).toBe(401);
    expect(problemDetailsSchema.parse(response.json()).code).toBe('invalid_signature');
    expect(await orderStatus(order.id)).toBe('pending_payment');
    const events = await database.db
      .select()
      .from(paymentEvents)
      .where(eq(paymentEvents.paymentId, attempt.paymentId));
    expect(events).toEqual([]);
  });

  it('refuses data for another shop even when signed with our key', async () => {
    const { order, attempt } = await liqpayAttempt();
    const data = encode(payment(attempt.paymentId, 'success', { public_key: 'sandbox_other' }));

    expect((await callback(data)).statusCode).toBe(401);
    expect(await orderStatus(order.id)).toBe('pending_payment');
  });

  it('never stores personal or card data', async () => {
    const { attempt } = await liqpayAttempt();
    await callback(
      encode(
        payment(attempt.paymentId, 'success', {
          ip: '203.0.113.7',
          sender_first_name: 'Олена',
          sender_last_name: 'Коваль',
          sender_phone: '380501234567',
          sender_card_mask2: '424242*42',
          card_token: 'secret-card-token',
        }),
      ),
    );

    const [event] = await database.db
      .select({ payload: paymentEvents.payload })
      .from(paymentEvents)
      .where(eq(paymentEvents.paymentId, attempt.paymentId));
    expect(event?.payload).toMatchObject({ order_id: attempt.paymentId, status: 'success' });
    expect(JSON.stringify(event?.payload)).not.toMatch(
      /203\.0\.113|Олена|Коваль|380501234567|424242|secret-card-token|sandbox_/,
    );
  });

  it('records verified data that does not parse, answering 200 so LiqPay stops retrying', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const data = encode({ public_key: PUBLIC_KEY, hello: 'world' });

    const response = await callback(data);

    expect(response.statusCode).toBe(200);
    const recorded = await database.db
      .select({ outcome: paymentEvents.outcome, payload: paymentEvents.payload })
      .from(paymentEvents)
      .where(eq(paymentEvents.provider, 'liqpay'));
    expect(recorded).toContainEqual({ outcome: 'ignored', payload: { unreadable: true } });
  });

  it('a checkout form posted back to the callback verifies, but is recorded as ignored (#181 G12)', async () => {
    // The form we hand out is signed with the same key and scheme as a callback. It carries no
    // `status`, so it never parses as a payment: recorded, changes nothing.
    const { order, attempt } = await liqpayAttempt();
    if (attempt.action.kind !== 'form') throw new Error('Expected a LiqPay form');
    const { data, signature } = attempt.action.fields;

    const response = await callback(data ?? '', signature);

    expect(response.statusCode).toBe(200);
    expect((await paymentRow(attempt.paymentId))?.status).toBe('created');
    expect(await orderStatus(order.id)).toBe('pending_payment');
  });

  it('a page only opened (`prepared`) changes nothing, so the customer can start again (#181 Q5)', async () => {
    const { order, attempt } = await liqpayAttempt();

    const response = await callback(encode(payment(attempt.paymentId, 'prepared')));

    expect(response.statusCode).toBe(200);
    expect((await paymentRow(attempt.paymentId))?.status).toBe('created');
    const events = await database.db
      .select({ outcome: paymentEvents.outcome })
      .from(paymentEvents)
      .where(eq(paymentEvents.paymentId, attempt.paymentId));
    expect(events).toEqual([{ outcome: 'ignored' }]);
    const again = await app.inject({
      method: 'POST',
      url: `/store/orders/${order.id}/payments`,
      headers: { 'idempotency-key': randomUUID(), 'x-order-token': order.accessToken ?? '' },
      payload: { provider: 'liqpay' },
    });
    expect(again.statusCode).toBe(201);
  });

  it('`wait_compensation` then `success` pay the order once and flag nothing (#181 T1)', async () => {
    const { order, attempt } = await liqpayAttempt();

    await callback(encode(payment(attempt.paymentId, 'wait_compensation')));
    await callback(encode(payment(attempt.paymentId, 'success')));

    expect(await orderStatus(order.id)).toBe('paid');
    expect(await paymentRow(attempt.paymentId)).toMatchObject({
      status: 'succeeded',
      excessReason: null,
    });
    const outbox = await database.db
      .select({ type: outboxEvents.eventType })
      .from(outboxEvents)
      .where(eq(outboxEvents.aggregateId, attempt.paymentId));
    expect(outbox).toEqual([{ type: 'payment.succeeded' }]);
  });

  describe('reconciliation', () => {
    async function aged(paymentId: string, expiresAt?: Date) {
      const past = new Date(Date.now() - 3 * MINUTE_MS);
      await database.db
        .update(payments)
        .set({ createdAt: past, updatedAt: past, ...(expiresAt && { expiresAt }) })
        .where(eq(payments.id, paymentId));
    }

    it('finds a success whose callback was lost', async () => {
      const { order, attempt } = await liqpayAttempt();
      await aged(attempt.paymentId);
      statuses.set(attempt.paymentId, { result: 'ok', ...payment(attempt.paymentId, 'success') });

      await reconciliation.handle();

      expect(requests).toContainEqual(
        expect.objectContaining({ action: 'status', order_id: attempt.paymentId }),
      );
      expect(await orderStatus(order.id)).toBe('paid');
    });

    it('fails a decline it finds (`try_again`, no callback), and still records a later success on the same page (#149)', async () => {
      const { order, attempt } = await liqpayAttempt();
      await aged(attempt.paymentId);
      // As the sandbox answered for a declined test card (2026-12-12).
      statuses.set(attempt.paymentId, {
        result: 'ok',
        ...payment(attempt.paymentId, 'try_again', {
          err_code: 'limit',
          err_description: 'Limit is exceeded',
        }),
      });

      await reconciliation.handle();

      expect(await paymentRow(attempt.paymentId)).toMatchObject({
        status: 'failed',
        failureReason: 'limit',
      });
      expect(await orderStatus(order.id)).toBe('pending_payment');

      // The customer tries again on the same page, and this time it goes through.
      statuses.set(attempt.paymentId, { result: 'ok', ...payment(attempt.paymentId, 'success') });
      await reconciliation.handle();

      expect((await paymentRow(attempt.paymentId))?.status).toBe('succeeded');
      expect(await orderStatus(order.id)).toBe('paid');
    });

    it('leaves a page not opened yet, and expires it once its deadline passed', async () => {
      const { attempt: open } = await liqpayAttempt();
      const { attempt: closed } = await liqpayAttempt();
      await aged(open.paymentId);
      await aged(closed.paymentId, new Date(Date.now() - 3 * MINUTE_MS));
      // Just closed: a payment from its last second may not show yet (#484 X2).
      const { attempt: closing } = await liqpayAttempt();
      await aged(closing.paymentId, new Date(Date.now() - MINUTE_MS));

      await reconciliation.handle();

      expect((await paymentRow(open.paymentId))?.status).toBe('created');
      expect((await paymentRow(closed.paymentId))?.status).toBe('expired');
      expect((await paymentRow(closing.paymentId))?.status).toBe('created');
    });

    it('records a payment made in the last second, reported after the page expired (#484 X2)', async () => {
      const { order, attempt } = await liqpayAttempt();
      const closedAt = new Date(Math.floor(Date.now() / 1000) * 1000 - 3 * MINUTE_MS);
      await aged(attempt.paymentId, closedAt);
      await reconciliation.handle();
      expect((await paymentRow(attempt.paymentId))?.status).toBe('expired');

      const paidAt = closedAt.getTime() - 1_000;
      await callback(encode(payment(attempt.paymentId, 'success', { end_date: paidAt })));

      expect(await paymentRow(attempt.paymentId)).toMatchObject({
        status: 'succeeded',
        excessReason: null,
        settledAt: new Date(paidAt),
      });
      expect(await orderStatus(order.id)).toBe('paid');
    });
  });
});
