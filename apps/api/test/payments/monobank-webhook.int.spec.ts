import { createSign, generateKeyPairSync, randomUUID } from 'node:crypto';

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
import { paymentEvents, payments, refunds } from '../../src/payments/payments.schema.js';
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

  it('ignores a reversal of a payment that never succeeded', async () => {
    const { invoiceId } = await orderWithInvoice();

    expect((await deliver(update(invoiceId, 'reversed'))).statusCode).toBe(200);

    const payment = await paymentOf(invoiceId);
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
