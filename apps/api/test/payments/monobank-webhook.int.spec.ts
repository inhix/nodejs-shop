import { createSign, generateKeyPairSync, randomUUID } from 'node:crypto';

import { Logger } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { paymentAttemptSchema, problemDetailsSchema } from '@shop/contracts';
import { eq, sql } from 'drizzle-orm';
import { http, HttpResponse } from 'msw/http';
import { setupServer } from 'msw/node';
import type { SetupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { categories, products, productVariants } from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { orders } from '../../src/orders/orders.schema.js';
import { OrdersService } from '../../src/orders/orders.service.js';
import type { PlacedOrder } from '../../src/orders/orders.service.js';
import { OutsideRefundsJob } from '../../src/payments/outside-refunds.job.js';
import { paymentEvents, payments, refunds } from '../../src/payments/payments.schema.js';
import { PaymentsService } from '../../src/payments/payments.service.js';
import { RefundsService } from '../../src/payments/refunds.service.js';
import { outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

const MONOBANK = 'https://monobank.test';
const TOTAL = 250_000;

/** A P-256 key pair: monobank's kind. The fake monobank serves the public half. */
function keyPair() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return {
    publicBase64: Buffer.from(publicKey.export({ type: 'spki', format: 'pem' })).toString('base64'),
    sign: (body: string) => createSign('SHA256').update(body).sign(privateKey).toString('base64'),
  };
}

describe('monobank webhook (real Postgres, fake monobank)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let monobank: SetupServer;
  let variantId: string;
  let counter = 0;
  let keyFetches = 0;
  const monobankKey = keyPair();
  const otherKey = keyPair();

  beforeAll(async () => {
    database = await createTestDatabase();
    // After the container, before the app: the key is fetched when the API starts.
    monobank = setupServer(
      http.post(`${MONOBANK}/api/merchant/invoice/create`, () =>
        HttpResponse.json({
          invoiceId: `inv-${String((counter += 1))}-${randomUUID()}`,
          pageUrl: `https://pay.mbnk.biz/inv-${String(counter)}`,
        }),
      ),
      http.post(`${MONOBANK}/api/merchant/invoice/remove`, () => new HttpResponse(null)),
      http.get(`${MONOBANK}/api/merchant/pubkey`, () => {
        keyFetches += 1;
        return HttpResponse.json({ key: monobankKey.publicBase64 });
      }),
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
    variantId = await variant();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    monobank.close();
    await app.close();
    await database.stop();
  });

  async function variant(): Promise<string> {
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
    return row?.id ?? '';
  }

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
          paymentDueAt: new Date(Date.now() + 30 * 60_000),
        },
        tx,
      ),
    );
  }

  /** An order with one monobank invoice; returns the order and the invoice ID. */
  async function orderWithInvoice() {
    const placed = await place();
    const invoiceId = await invoiceFor(placed);
    return { placed, invoiceId };
  }

  async function invoiceFor(placed: PlacedOrder): Promise<string> {
    const response = await app.inject({
      method: 'POST',
      url: `/store/orders/${placed.id}/payments`,
      headers: { 'idempotency-key': randomUUID(), 'x-order-token': placed.accessToken ?? '' },
      payload: { provider: 'monobank' },
    });
    expect(response.statusCode).toBe(201);
    const { paymentId } = paymentAttemptSchema.parse(response.json());
    const [row] = await database.db.select().from(payments).where(eq(payments.id, paymentId));
    return row?.providerRef ?? '';
  }

  let clock = Date.parse('2026-12-10T10:00:00Z');
  /** A monobank update body, each one a second later than the last unless given a time. */
  function update(invoiceId: string, status: string, extra: Record<string, unknown> = {}) {
    clock += 1_000;
    return JSON.stringify({
      invoiceId,
      status,
      amount: TOTAL,
      ccy: 980,
      finalAmount: TOTAL,
      createdDate: '2026-12-10T09:59:00Z',
      modifiedDate: new Date(clock).toISOString(),
      reference: 'ignored-here',
      ...extra,
    });
  }

  /** Sends `body` exactly as given, signed (by monobank's key unless told otherwise). */
  function deliver(body: string, signature: string | null = monobankKey.sign(body)) {
    return app.inject({
      method: 'POST',
      url: '/webhooks/monobank',
      headers: {
        'content-type': 'application/json',
        ...(signature === null ? {} : { 'x-sign': signature }),
      },
      payload: body,
    });
  }

  async function paymentOf(invoiceId: string) {
    const [row] = await database.db
      .select()
      .from(payments)
      .where(eq(payments.providerRef, invoiceId));
    if (row === undefined) throw new Error(`no payment for ${invoiceId}`);
    return row;
  }

  async function orderStatus(orderId: string) {
    const [row] = await database.db
      .select({ status: orders.status })
      .from(orders)
      .where(eq(orders.id, orderId));
    return row?.status;
  }

  async function eventsOf(invoiceId: string) {
    return database.db
      .select()
      .from(paymentEvents)
      .where(eq(paymentEvents.provider, 'monobank'))
      .then((rows) => rows.filter((row) => row.dedupKey.startsWith(`${invoiceId}:`)));
  }

  async function outboxOf(paymentId: string) {
    const rows = await database.db
      .select({ type: outboxEvents.eventType, payload: outboxEvents.payload })
      .from(outboxEvents)
      .where(eq(outboxEvents.aggregateId, paymentId));
    return rows;
  }

  it('fetched monobank’s key when the API started', () => {
    expect(keyFetches).toBe(1);
  });

  it('a successful payment pays the order in the same step and tells the outbox', async () => {
    const { placed, invoiceId } = await orderWithInvoice();
    expect((await deliver(update(invoiceId, 'processing'))).statusCode).toBe(200);
    expect((await paymentOf(invoiceId)).status).toBe('processing');

    const response = await deliver(update(invoiceId, 'success'));

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ received: true });
    const payment = await paymentOf(invoiceId);
    expect(payment).toMatchObject({ status: 'succeeded', excessReason: null });
    expect(await orderStatus(placed.id)).toBe('paid');
    expect(await outboxOf(payment.id)).toEqual([
      {
        type: 'payment.succeeded',
        payload: {
          paymentId: payment.id,
          orderId: placed.id,
          provider: 'monobank',
          excessReason: null,
          failureReason: null,
        },
      },
    ]);
    expect((await eventsOf(invoiceId)).map((row) => row.outcome)).toEqual(['applied', 'applied']);
  });

  it('a repeated update is answered 200 and changes nothing', async () => {
    const { invoiceId } = await orderWithInvoice();
    const body = update(invoiceId, 'success');
    await deliver(body);
    const payment = await paymentOf(invoiceId);

    const again = await deliver(body);

    expect(again.statusCode).toBe(200);
    expect(await eventsOf(invoiceId)).toHaveLength(1);
    expect(await outboxOf(payment.id)).toHaveLength(1);
  });

  it('two copies at once: one is applied, the other is a repeat', async () => {
    const { placed, invoiceId } = await orderWithInvoice();
    const body = update(invoiceId, 'success');

    const answers = await Promise.all([deliver(body), deliver(body), deliver(body)]);

    expect(answers.map((answer) => answer.statusCode)).toEqual([200, 200, 200]);
    expect(await orderStatus(placed.id)).toBe('paid');
    expect(await eventsOf(invoiceId)).toHaveLength(1);
    expect(await outboxOf((await paymentOf(invoiceId)).id)).toHaveLength(1);
  });

  it('an older update arriving after a newer one is recorded as stale', async () => {
    const { placed, invoiceId } = await orderWithInvoice();
    const processing = update(invoiceId, 'processing');
    const success = update(invoiceId, 'success');

    await deliver(success);
    const late = await deliver(processing);

    expect(late.statusCode).toBe(200);
    expect((await paymentOf(invoiceId)).status).toBe('succeeded');
    expect(await orderStatus(placed.id)).toBe('paid');
    const outcomes = Object.fromEntries(
      (await eventsOf(invoiceId)).map((row): [string, string] => [
        row.dedupKey.split(':')[1] ?? '',
        row.outcome,
      ]),
    );
    expect(outcomes).toEqual({ success: 'applied', processing: 'stale' });
  });

  it('a failure records monobank’s error code; the order keeps waiting', async () => {
    const { placed, invoiceId } = await orderWithInvoice();

    await deliver(update(invoiceId, 'failure', { errCode: '59', failureReason: 'Підозра' }));

    const payment = await paymentOf(invoiceId);
    expect(payment).toMatchObject({ status: 'failed', failureReason: '59' });
    expect(await orderStatus(placed.id)).toBe('pending_payment');
    expect((await outboxOf(payment.id)).map((row) => row.type)).toEqual(['payment.failed']);
  });

  it('a success in the same second as a recorded decline still pays the order (#226 P3)', async () => {
    const { placed, invoiceId } = await orderWithInvoice();
    // monobank's times are to the second: a decline and a success can share one.
    const second = '2026-12-10T11:00:00Z';

    await deliver(update(invoiceId, 'failure', { errCode: '59', modifiedDate: second }));
    const success = await deliver(update(invoiceId, 'success', { modifiedDate: second }));

    expect(success.statusCode).toBe(200);
    const payment = await paymentOf(invoiceId);
    expect(payment).toMatchObject({ status: 'succeeded', failureReason: null });
    expect(await orderStatus(placed.id)).toBe('paid');
    const outcomes = Object.fromEntries(
      (await eventsOf(invoiceId)).map((row): [string, string] => [
        row.dedupKey.split(':')[1] ?? '',
        row.outcome,
      ]),
    );
    expect(outcomes).toEqual({ failure: 'applied', success: 'applied' });
  });

  it('money for an order that expired meanwhile is flagged to go back', async () => {
    const { placed, invoiceId } = await orderWithInvoice();
    await database.db.transaction((tx) =>
      app
        .get(OrdersService)
        .applyEvent(placed.id, { type: 'reservation_expired', actor: 'system' }, null, tx),
    );

    expect((await deliver(update(invoiceId, 'success'))).statusCode).toBe(200);

    const payment = await paymentOf(invoiceId);
    expect(payment).toMatchObject({ status: 'succeeded', excessReason: 'order_not_payable' });
    expect(await orderStatus(placed.id)).toBe('cancelled');
    expect((await outboxOf(payment.id)).map((row) => row.type)).toEqual(['payment.excess']);
  });

  it('a second invoice paid for an already paid order is flagged as a duplicate', async () => {
    // The customer opened two payment pages (the first was retired) and paid both.
    const placed = await place();
    const first = await invoiceFor(placed);
    const second = await invoiceFor(placed);

    await deliver(update(second, 'success'));
    await deliver(update(first, 'success'));

    expect(await orderStatus(placed.id)).toBe('paid');
    expect(await paymentOf(second)).toMatchObject({ status: 'succeeded', excessReason: null });
    const extra = await paymentOf(first);
    expect(extra).toMatchObject({ status: 'succeeded', excessReason: 'duplicate' });
    // First retired by the second attempt (#185 J12), then paid anyway: money to give back.
    expect((await outboxOf(extra.id)).map((row) => row.type)).toEqual([
      'payment.failed',
      'payment.excess',
    ]);
  });

  it('a different amount or currency does not pay the order', async () => {
    const cheaper = await orderWithInvoice();
    const dollars = await orderWithInvoice();

    await deliver(update(cheaper.invoiceId, 'success', { amount: 100, finalAmount: 100 }));
    await deliver(update(dollars.invoiceId, 'success', { ccy: 840 }));

    for (const { placed, invoiceId } of [cheaper, dollars]) {
      expect(await orderStatus(placed.id)).toBe('pending_payment');
      expect((await paymentOf(invoiceId)).excessReason).toBe('order_not_payable');
    }
    // What was taken is what goes back (#423 M15); a sum not in hryvnias is not one of ours.
    expect((await paymentOf(cheaper.invoiceId)).amount).toBe(100);
    expect((await paymentOf(dollars.invoiceId)).amount).toBe(TOTAL);

    const { id: paymentId } = await paymentOf(cheaper.invoiceId);
    expect(await app.get(RefundsService).requestForExcess(paymentId)).toBe(true);
    await deliver(update(cheaper.invoiceId, 'reversed', { amount: 100, finalAmount: 0 }));
    expect(
      await database.db.select().from(refunds).where(eq(refunds.paymentId, paymentId)),
    ).toMatchObject([{ reason: 'excess', status: 'succeeded', amount: 100 }]);
  });

  it('a newer failure after a success leaves the payment succeeded', async () => {
    const { placed, invoiceId } = await orderWithInvoice();
    await deliver(update(invoiceId, 'success'));

    expect((await deliver(update(invoiceId, 'failure', { errCode: '59' }))).statusCode).toBe(200);

    const payment = await paymentOf(invoiceId);
    expect(payment).toMatchObject({ status: 'succeeded', failureReason: null });
    expect(await orderStatus(placed.id)).toBe('paid');
    expect((await outboxOf(payment.id)).map((row) => row.type)).toEqual(['payment.succeeded']);
  });

  it('records a payment reversed outside the shop as a manual refund, leaving the order (#255)', async () => {
    const { placed, invoiceId } = await orderWithInvoice();
    await deliver(update(invoiceId, 'success'));

    expect((await deliver(update(invoiceId, 'reversed'))).statusCode).toBe(200);
    // The same webhook again: one refund.
    expect((await deliver(update(invoiceId, 'reversed'))).statusCode).toBe(200);

    const payment = await paymentOf(invoiceId);
    expect(payment.status).toBe('succeeded');
    expect(await orderStatus(placed.id)).toBe('paid');
    const recorded = await database.db
      .select()
      .from(refunds)
      .where(eq(refunds.paymentId, payment.id));
    expect(recorded).toMatchObject([
      { reason: 'manual', method: 'provider', status: 'succeeded', amount: TOTAL },
    ]);
    const reversed = (await eventsOf(invoiceId)).find((row) => row.dedupKey.includes(':reversed:'));
    expect(reversed?.outcome).toBe('applied');
    const [refundEvent] = await outboxOf(recorded[0]?.id ?? '');
    expect(refundEvent?.type).toBe('refund.succeeded');
  });

  it('a reversal after a refused refund settles that refund and completes the order', async () => {
    const { placed, invoiceId } = await orderWithInvoice();
    await deliver(update(invoiceId, 'success'));
    await database.db.transaction(async (tx) => {
      const cancelled = await app
        .get(OrdersService)
        .applyEvent(placed.id, { type: 'cancel_requested', actor: 'staff' }, null, tx);
      if (!cancelled.ok) throw new Error('setup: cancel refused');
    });
    const refundsService = app.get(RefundsService);
    expect(await refundsService.requestForOrder(placed.id)).toBe(true);
    // monobank still reports the payment as paid and refuses the cancellation.
    const paid = update(invoiceId, 'success');
    monobank.use(
      http.get(`${MONOBANK}/api/merchant/invoice/status`, () =>
        HttpResponse.json(JSON.parse(paid) as Record<string, unknown>),
      ),
      http.post(`${MONOBANK}/api/merchant/invoice/cancel`, () =>
        HttpResponse.json({ errCode: 'BAD_REQUEST', errText: 'refused' }, { status: 400 }),
      ),
    );
    const payment = await paymentOf(invoiceId);
    const [refund] = await database.db
      .select()
      .from(refunds)
      .where(eq(refunds.paymentId, payment.id));
    try {
      expect(await refundsService.process(refund?.id ?? '')).toBe('failed');
    } finally {
      monobank.resetHandlers();
    }
    expect(await orderStatus(placed.id)).toBe('refund_pending');

    // Yet the money went back (the refusal raced an earlier send, or staff refunded by hand).
    expect((await deliver(update(invoiceId, 'reversed'))).statusCode).toBe(200);

    expect(
      await database.db.select().from(refunds).where(eq(refunds.paymentId, payment.id)),
    ).toMatchObject([
      { id: refund?.id, reason: 'order', status: 'succeeded', failureReason: null },
    ]);
    expect(await orderStatus(placed.id)).toBe('refunded');
    expect((await outboxOf(refund?.id ?? '')).map((row) => row.type)).toEqual([
      'refund.requested',
      'refund.failed',
      'refund.succeeded',
    ]);
  });

  // #472 T8: a refund in the cabinet whose webhook never came.
  describe('refunds made in the cabinet, found without a webhook', () => {
    const DAY_MS = 24 * 60 * 60 * 1000;
    const answers = new Map<string, () => Response>();
    const asked: string[] = [];

    beforeEach(async () => {
      answers.clear();
      asked.length = 0;
      // The payments of the tests above would be asked about too: leave only this test's.
      await database.db.execute(sql`
        INSERT INTO refunds (payment_id, order_id, reason, method, status, amount, currency)
        SELECT id, order_id, 'manual', 'provider', 'succeeded', amount, currency
        FROM payments WHERE status = 'succeeded' ON CONFLICT DO NOTHING`);
      monobank.use(
        http.get(`${MONOBANK}/api/merchant/invoice/status`, ({ request }) => {
          const id = new URL(request.url).searchParams.get('invoiceId') ?? '';
          asked.push(id);
          return answers.get(id)?.() ?? HttpResponse.json({ errCode: 'X' }, { status: 500 });
        }),
      );
    });

    afterEach(() => {
      monobank.resetHandlers();
    });

    const look = (now = new Date(), limits = {}) =>
      app.get(PaymentsService).findOutsideRefunds(now, limits);

    const answer = (invoiceId: string, body: string) =>
      answers.set(invoiceId, () => HttpResponse.json(JSON.parse(body) as Record<string, unknown>));

    async function paidOrder() {
      const { placed, invoiceId } = await orderWithInvoice();
      const success = update(invoiceId, 'success');
      await deliver(success);
      answer(invoiceId, success);
      const { id: paymentId } = await paymentOf(invoiceId);
      return { placed, invoiceId, paymentId };
    }

    const refundsOf = (paymentId: string) =>
      database.db.select().from(refunds).where(eq(refunds.paymentId, paymentId));

    it('records it once, and the webhook that comes later changes nothing', async () => {
      const { placed, invoiceId, paymentId } = await paidOrder();
      const reversed = update(invoiceId, 'reversed', { finalAmount: 0 });
      answer(invoiceId, reversed);

      // As the worker runs it.
      await new OutsideRefundsJob(app.get(PaymentsService)).handle();

      expect(asked).toEqual([invoiceId]);
      const [refund, ...others] = await refundsOf(paymentId);
      expect(others).toEqual([]);
      expect(refund).toMatchObject({ reason: 'manual', status: 'succeeded', amount: TOTAL });
      // Staff decide about the order (ADR 0022).
      expect(await orderStatus(placed.id)).toBe('paid');

      // The same update as a webhook, one the bank dates differently, and another look.
      expect((await deliver(reversed)).statusCode).toBe(200);
      expect((await deliver(update(invoiceId, 'reversed'))).statusCode).toBe(200);
      expect(await look()).toMatchObject({ checked: 0, found: 0 });

      expect(await refundsOf(paymentId)).toHaveLength(1);
      // One event, so one return receipt and one alert.
      expect((await outboxOf(refund?.id ?? '')).map((row) => row.type)).toEqual([
        'refund.succeeded',
      ]);
    });

    it('does not ask about a payment whose webhook came', async () => {
      const { invoiceId, paymentId } = await paidOrder();
      await deliver(update(invoiceId, 'reversed'));

      expect(await look()).toMatchObject({ checked: 0, found: 0 });

      expect(asked).toEqual([]);
      expect(await refundsOf(paymentId)).toHaveLength(1);
    });

    it('records one refund when the webhook arrives during the look', async () => {
      const { invoiceId, paymentId } = await paidOrder();
      const body = JSON.parse(update(invoiceId, 'reversed')) as Record<string, unknown>;
      monobank.use(
        http.get(`${MONOBANK}/api/merchant/invoice/status`, async () => {
          // Dated differently, so only the refund itself can tell the two apart.
          await deliver(update(invoiceId, 'reversed'));
          return HttpResponse.json(body);
        }),
      );

      await look();

      const recorded = await refundsOf(paymentId);
      expect(recorded).toHaveLength(1);
      expect(await outboxOf(recorded[0]?.id ?? '')).toHaveLength(1);
    });

    it('completes a cancelled order whose own refund the bank had refused', async () => {
      const { placed, invoiceId, paymentId } = await paidOrder();
      await database.db.transaction((tx) =>
        app
          .get(OrdersService)
          .applyEvent(placed.id, { type: 'cancel_requested', actor: 'staff' }, null, tx),
      );
      await app.get(RefundsService).requestForOrder(placed.id);
      // Its own job asks about an open refund.
      await look();
      expect(asked).toEqual([]);
      await database.db
        .update(refunds)
        .set({ status: 'failed' })
        .where(eq(refunds.paymentId, paymentId));
      answer(invoiceId, update(invoiceId, 'reversed'));

      expect(await look()).toMatchObject({ found: 1 });

      expect(await refundsOf(paymentId)).toMatchObject([{ reason: 'order', status: 'succeeded' }]);
      expect(await orderStatus(placed.id)).toBe('refunded');
    });

    const partlyTold = async (paymentId: string) =>
      (await outboxOf(paymentId)).filter((row) => row.type === 'payment.partly_refunded').length;

    it('takes nothing but a full refund for one', async () => {
      const partly = {
        finalAmount: TOTAL - 50_000,
        cancelList: [{ status: 'success', amount: 50_000, ccy: 980 }],
      };
      const paid = await Promise.all([1, 2, 3, 4, 5, 6].map(() => paidOrder()));
      const [still, part, partReversed, running, unreadable, other] = paid.map(
        (row) => row.invoiceId,
      );
      if (!still || !part || !partReversed || !running || !unreadable || !other) throw new Error();
      answer(
        still,
        update(still, 'success', { cancelList: [{ status: 'failure', amount: 50_000, ccy: 980 }] }),
      );
      answer(part, update(part, 'success', partly));
      answer(partReversed, update(partReversed, 'reversed', partly));
      answer(
        running,
        update(running, 'success', {
          cancelList: [{ status: 'processing', amount: TOTAL, ccy: 980 }],
        }),
      );
      answers.set(unreadable, () => HttpResponse.text('<html>maintenance</html>'));
      // The amount is not this payment's.
      answer(other, update(other, 'reversed', { amount: 50_000 }));

      expect(await look()).toMatchObject({ checked: 5, found: 0, failedChecks: 1 });

      for (const { paymentId, placed } of paid) {
        expect(await refundsOf(paymentId)).toEqual([]);
        expect(await orderStatus(placed.id)).toBe('paid');
      }
      // Staff are told of both, and once however often we look (#472 T13).
      expect(await look()).toMatchObject({ found: 0 });
      for (const [index, told] of [0, 1, 1, 0, 0, 1].entries()) {
        expect(await partlyTold(paid[index]?.paymentId ?? '')).toBe(told);
      }
      // The rest is returned later: now it is a full refund.
      answer(partReversed, update(partReversed, 'reversed', { finalAmount: 0 }));
      expect(await look()).toMatchObject({ found: 1 });
    });

    it('takes a webhook about a partial refund for no refund either', async () => {
      const { invoiceId, paymentId } = await paidOrder();

      await deliver(update(invoiceId, 'reversed', { finalAmount: 1 }));

      expect(await refundsOf(paymentId)).toEqual([]);
      expect(await partlyTold(paymentId)).toBe(1);
    });

    it('tells staff again when another part goes back, even in the same second (#472 T13)', async () => {
      const { invoiceId, paymentId } = await paidOrder();
      const { providerModifiedAt } = await paymentOf(invoiceId);
      const parts = (...amounts: number[]) =>
        update(invoiceId, 'success', {
          modifiedDate: '2026-12-11T10:00:00Z',
          cancelList: amounts.map((amount) => ({ status: 'success', amount, ccy: 980 })),
        });

      await deliver(parts(10_000));
      await deliver(parts(10_000));
      expect(await partlyTold(paymentId)).toBe(1);
      await deliver(parts(10_000, 5_000));
      expect(await partlyTold(paymentId)).toBe(2);

      // Still paid, and on the day it was paid: the payout check goes by that time.
      expect(await paymentOf(invoiceId)).toMatchObject({ status: 'succeeded', providerModifiedAt });
      expect(await refundsOf(paymentId)).toEqual([]);
    });

    it('asks for 30 days after the payment', async () => {
      const { invoiceId } = await paidOrder();

      await look(new Date(Date.now() + 31 * DAY_MS));
      expect(asked).toEqual([]);

      await look(new Date(Date.now() + 29 * DAY_MS));
      expect(asked).toEqual([invoiceId]);
    });

    it('asks about a few per run, the newest first, and goes on where it stopped', async () => {
      const oldest = await paidOrder();
      const middle = await paidOrder();
      const newest = await paidOrder();

      // One the bank cannot answer for does not hold up the others.
      answers.delete(middle.invoiceId);
      expect(await look(new Date(), { maxChecks: 2 })).toMatchObject({
        failedChecks: 1,
        stopped: true,
      });
      expect(asked).toEqual([newest.invoiceId, middle.invoiceId]);

      asked.length = 0;
      expect(await look(new Date(), { budgetMs: 0 })).toMatchObject({ stopped: true });
      expect(asked).toEqual([oldest.invoiceId]);

      asked.length = 0;
      expect(await look()).toMatchObject({ checked: 2, failedChecks: 1, stopped: false });
      expect(asked.toSorted()).toEqual(
        [oldest.invoiceId, middle.invoiceId, newest.invoiceId].toSorted(),
      );
    });
  });

  it('records money taken and returned before we saw it, leaving the order (#484 X6, #472 T15)', async () => {
    const { placed, invoiceId } = await orderWithInvoice();
    const lateSuccess = update(invoiceId, 'success');
    await deliver(update(invoiceId, 'failure', { errCode: '59' }));

    expect((await deliver(update(invoiceId, 'reversed'))).statusCode).toBe(200);
    await deliver(lateSuccess);
    await deliver(update(invoiceId, 'reversed'));

    const payment = await paymentOf(invoiceId);
    // Closed, so nobody asks about it again and the customer can pay with another one.
    expect(payment).toMatchObject({
      status: 'succeeded',
      excessReason: 'order_not_payable',
      failureReason: null,
      settledAt: expect.any(Date) as Date,
    });
    expect(payment.providerModifiedAt).toEqual(payment.settledAt);
    expect(await orderStatus(placed.id)).toBe('pending_payment');
    expect((await outboxOf(payment.id)).map((row) => row.type)).toEqual([
      'payment.failed',
      'payment.excess',
    ]);
    const recorded = await database.db
      .select()
      .from(refunds)
      .where(eq(refunds.paymentId, payment.id));
    expect(recorded).toMatchObject([{ reason: 'manual', status: 'succeeded', amount: TOTAL }]);
    // The excess event finds nothing left to give back.
    expect(await app.get(RefundsService).requestForExcess(payment.id)).toBe(false);
    await deliver(update(await invoiceFor(placed), 'success'));
    expect(await orderStatus(placed.id)).toBe('paid');
  });

  it('leaves a reversal alone whose sum it cannot read', async () => {
    const { invoiceId } = await orderWithInvoice();

    expect((await deliver(update(invoiceId, 'reversed', { ccy: 840 }))).statusCode).toBe(200);

    const payment = await paymentOf(invoiceId);
    expect(payment.status).toBe('created');
    expect(
      await database.db.select().from(refunds).where(eq(refunds.paymentId, payment.id)),
    ).toEqual([]);
  });

  it('records an update for an invoice we do not know, without a payment', async () => {
    const invoiceId = `unknown-${randomUUID()}`;

    expect((await deliver(update(invoiceId, 'success'))).statusCode).toBe(200);

    expect(await eventsOf(invoiceId)).toMatchObject([{ outcome: 'ignored', paymentId: null }]);
  });

  it('never stores card or wallet details', async () => {
    const { invoiceId } = await orderWithInvoice();

    await deliver(
      update(invoiceId, 'success', {
        paymentInfo: { maskedPan: '444403******1902', rrn: '060189181768', bank: 'Універсал' },
        walletData: { cardToken: 'secret-card-token', walletId: 'w-1' },
      }),
    );

    const [event] = await eventsOf(invoiceId);
    expect(event?.payload).toMatchObject({ invoiceId, status: 'success', amount: TOTAL });
    expect(JSON.stringify(event?.payload)).not.toMatch(/maskedPan|444403|cardToken|walletId/);
  });

  it('stores only the fields it knows, whatever monobank adds (#198 L11)', async () => {
    const { invoiceId } = await orderWithInvoice();

    await deliver(
      update(invoiceId, 'success', { customerEmail: 'olena@example.com', maskedPan: '444403' }),
    );

    const [event] = await eventsOf(invoiceId);
    expect(Object.keys(event?.payload ?? {}).sort()).toEqual(
      [
        'amount',
        'ccy',
        'createdDate',
        'finalAmount',
        'invoiceId',
        'modifiedDate',
        'reference',
        'status',
      ].sort(),
    );
  });

  it('applies a signed update without modifiedDate, using createdDate (#198 L5)', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { placed, invoiceId } = await orderWithInvoice();
    const body = JSON.stringify({
      invoiceId,
      status: 'success',
      amount: TOTAL,
      ccy: 980,
      createdDate: '2026-12-10T09:59:00Z',
    });

    expect((await deliver(body)).statusCode).toBe(200);

    expect(await paymentOf(invoiceId)).toMatchObject({
      status: 'succeeded',
      providerModifiedAt: new Date('2026-12-10T09:59:00Z'),
    });
    expect(await orderStatus(placed.id)).toBe('paid');
  });

  it('checks the signature on any JSON body, not only an object (#198 L17)', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const body = JSON.stringify(['not', 'an', 'update']);

    expect((await deliver(body, null)).statusCode).toBe(401);
    expect((await deliver(body)).statusCode).toBe(200);
  });

  it('a second success leaves the payment paid once, with nothing to give back (#181 T1)', async () => {
    const { placed, invoiceId } = await orderWithInvoice();

    const firstSuccess = update(invoiceId, 'success');
    await deliver(firstSuccess);
    await deliver(update(invoiceId, 'success'));

    const row = await paymentOf(invoiceId);
    // Settled when the first success says, not the repeat (#185 J5).
    expect(row).toMatchObject({
      status: 'succeeded',
      excessReason: null,
      settledAt: new Date((JSON.parse(firstSuccess) as { modifiedDate: string }).modifiedDate),
    });
    expect(await orderStatus(placed.id)).toBe('paid');
    expect((await outboxOf(row.id)).map((event) => event.type)).toEqual(['payment.succeeded']);
  });

  it('a second failure tells the outbox once (#181 T6)', async () => {
    const { invoiceId } = await orderWithInvoice();

    await deliver(update(invoiceId, 'failure', { errCode: '59' }));
    await deliver(update(invoiceId, 'failure', { errCode: '60' }));

    const row = await paymentOf(invoiceId);
    expect(row).toMatchObject({ status: 'failed', failureReason: '59' });
    expect((await outboxOf(row.id)).map((event) => event.type)).toEqual(['payment.failed']);
  });

  describe('checking the signature before the body (#181 G8)', () => {
    it('refuses an unsigned body that is not an update with 401, not 400', async () => {
      const response = await deliver(JSON.stringify({ hello: 'world' }), null);

      expect(response.statusCode).toBe(401);
      expect(problemDetailsSchema.parse(response.json()).code).toBe('invalid_signature');
    });

    it('records a signed body it cannot read as ignored, answers 200, and logs an error', async () => {
      const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const body = JSON.stringify({ invoiceId: 'inv-unreadable', status: 'success' });
      const unreadable = async () =>
        (
          await database.db
            .select({ outcome: paymentEvents.outcome, payload: paymentEvents.payload })
            .from(paymentEvents)
            .where(eq(paymentEvents.provider, 'monobank'))
        ).filter((event) => (event.payload as { unreadable?: boolean }).unreadable === true);
      const before = (await unreadable()).length;

      const first = await deliver(body);
      const repeat = await deliver(body);

      expect([first.statusCode, repeat.statusCode]).toEqual([200, 200]);
      expect((await unreadable()).length).toBe(before + 1);
      expect(error).toHaveBeenCalledWith(
        { provider: 'monobank' },
        'Verified webhook we cannot read; stored as ignored',
      );
    });
  });

  describe('signatures', () => {
    it.each([
      ['missing', () => null],
      ['not base64 of a signature', () => 'bm90IGEgc2lnbmF0dXJl'],
      ['made with another key', (body: string) => otherKey.sign(body)],
      ['made for other bytes', (body: string) => monobankKey.sign(`${body} `)],
    ])('refuses a signature %s with 401 and stores nothing', async (_name, signatureFor) => {
      const { placed, invoiceId } = await orderWithInvoice();
      const body = update(invoiceId, 'success');

      const response = await deliver(body, signatureFor(body));

      expect(response.statusCode).toBe(401);
      expect(problemDetailsSchema.parse(response.json()).code).toBe('invalid_signature');
      // RFC 9110: a 401 names how to authenticate (#185 J15).
      expect(response.headers['www-authenticate']).toBe('Signature realm="monobank"');
      expect(await eventsOf(invoiceId)).toEqual([]);
      expect((await paymentOf(invoiceId)).status).toBe('created');
      expect(await orderStatus(placed.id)).toBe('pending_payment');
    });

    it('checks the exact bytes received, however they are spaced', async () => {
      const { placed, invoiceId } = await orderWithInvoice();
      const compact = update(invoiceId, 'success');
      // monobank's own example is pretty-printed; parsing and re-serialising would change it.
      const spaced = JSON.stringify(JSON.parse(compact), null, 2);

      expect((await deliver(spaced, monobankKey.sign(compact))).statusCode).toBe(401);
      expect((await deliver(spaced, monobankKey.sign(spaced))).statusCode).toBe(200);
      expect(await orderStatus(placed.id)).toBe('paid');
    });
  });
});
