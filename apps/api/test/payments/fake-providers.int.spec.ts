import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { Logger } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { paymentAttemptSchema } from '@shop/contracts';
import type { CardPaymentProvider } from '@shop/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { categories, products, productVariants } from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { createApp } from '../../src/app.factory.js';
import { createFakePaymentProviders } from '../../src/dev/fake-payment-providers.js';
import { orders } from '../../src/orders/orders.schema.js';
import { OrdersService } from '../../src/orders/orders.service.js';
import { PaymentReconciliationJob } from '../../src/payments/payment-reconciliation.job.js';
import { paymentEvents, payments, refunds } from '../../src/payments/payments.schema.js';
import { RefundsService } from '../../src/payments/refunds.service.js';
import { PaymentsService } from '../../src/payments/payments.service.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { startMigratedDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

const PUBLIC_KEY = 'sandbox_fake_public';
const PRIVATE_KEY = 'sandbox_fake_private';
const TOTAL = 73_400;

/** A port nothing listens on right now. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

// The whole local flow of docs/runbooks/payment-sandbox.md: the API listens on a real port and
// the fake providers post their signed webhooks to it over HTTP, as a provider would.
describe('fake payment providers with the real API (real Postgres)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let fake: Server;
  let fakeUrl: string;
  let variantId: string;

  beforeAll(async () => {
    database = await startMigratedDatabase();
    fake = createServer();
    await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', resolve));
    fakeUrl = `http://127.0.0.1:${String((fake.address() as AddressInfo).port)}`;
    const handler = createFakePaymentProviders({
      baseUrl: fakeUrl,
      liqpayPublicKey: PUBLIC_KEY,
      liqpayPrivateKey: PRIVATE_KEY,
      // The API's token: every monobank call in these tests must carry it (#198 L21).
      monobankToken: 'fake-token',
    });
    fake.on('request', (request, response) => {
      void handler(request, response);
    });
    const apiPort = await freePort();
    app = await createApp(
      parseConfig({
        ...UNUSED_STORAGE,
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        DATABASE_URL: database.url,
        REDIS_URL: 'redis://127.0.0.1:1',
        CARD_PAYMENT_PROVIDERS: 'monobank,liqpay',
        MONOBANK_TOKEN: 'fake-token',
        MONOBANK_API_URL: `${fakeUrl}/monobank`,
        LIQPAY_PUBLIC_KEY: PUBLIC_KEY,
        LIQPAY_PRIVATE_KEY: PRIVATE_KEY,
        LIQPAY_API_URL: `${fakeUrl}/liqpay`,
        PUBLIC_API_URL: `http://127.0.0.1:${String(apiPort)}`,
        STOREFRONT_URL: 'http://127.0.0.1:1',
      }),
    );
    await app.listen(apiPort, '127.0.0.1');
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

  afterAll(async () => {
    await app.close();
    await new Promise((resolve) => fake.close(resolve));
    await database.stop();
  });

  async function pay(provider: CardPaymentProvider) {
    const order = await database.db.transaction((tx) =>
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
    const response = await app.inject({
      method: 'POST',
      url: `/store/orders/${order.id}/payments`,
      headers: { 'idempotency-key': randomUUID(), 'x-order-token': order.accessToken ?? '' },
      payload: { provider },
    });
    expect(response.statusCode).toBe(201);
    return { order, attempt: paymentAttemptSchema.parse(response.json()) };
  }

  /** What a customer's browser does on the fake page: picks an outcome. */
  async function choose(pageUrl: string, outcome: string) {
    const answer = await fetch(`${pageUrl}?outcome=${outcome}`, {
      method: 'POST',
      redirect: 'manual',
    });
    return { status: answer.status, result: answer.headers.get('x-fake-result') };
  }

  async function orderStatus(id: string) {
    const [row] = await database.db
      .select({ status: orders.status })
      .from(orders)
      .where(eq(orders.id, id));
    return row?.status;
  }

  it('monobank: the fake invoice page sends a signed webhook that pays the order', async () => {
    const { order, attempt } = await pay('monobank');
    if (attempt.action.kind !== 'redirect') throw new Error('monobank redirects');
    expect(attempt.action.url.startsWith(`${fakeUrl}/monobank/pay/`)).toBe(true);

    expect(await choose(attempt.action.url, 'success')).toEqual({
      status: 303,
      result: 'webhook answered 200',
    });

    expect(await orderStatus(order.id)).toBe('paid');
  });

  it('LiqPay: the signed checkout form leads to a page whose callback pays the order', async () => {
    const { order, attempt } = await pay('liqpay');
    if (attempt.action.kind !== 'form') throw new Error('LiqPay posts a form');
    const checkout = await fetch(attempt.action.action, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(attempt.action.fields).toString(),
      redirect: 'manual',
    });
    expect(checkout.status).toBe(303);
    const page = checkout.headers.get('location') ?? '';
    expect((await fetch(page)).status).toBe(200);

    expect(await choose(page, 'success')).toEqual({
      status: 303,
      result: 'webhook answered 200',
    });

    expect(await orderStatus(order.id)).toBe('paid');
  });

  it('LiqPay: a decline sends no callback, as in the sandbox; a later success on the page pays (#234)', async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { order, attempt } = await pay('liqpay');
    if (attempt.action.kind !== 'form') throw new Error('LiqPay posts a form');
    const checkout = await fetch(attempt.action.action, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(attempt.action.fields).toString(),
      redirect: 'manual',
    });
    const page = checkout.headers.get('location') ?? '';

    // Declined: no callback, so the attempt looks untouched until reconciliation asks.
    expect((await choose(page, 'failure')).result).toContain('no callback');
    const statusOf = async () =>
      (
        await database.db
          .select({ status: payments.status, failureReason: payments.failureReason })
          .from(payments)
          .where(eq(payments.id, attempt.paymentId))
      )[0];
    expect(await statusOf()).toEqual({ status: 'created', failureReason: null });
    const past = new Date(Date.now() - 3 * 60_000);
    await database.db
      .update(payments)
      .set({ createdAt: past, updatedAt: past })
      .where(eq(payments.id, attempt.paymentId));
    await new PaymentReconciliationJob(app.get(PaymentsService), app.get(RefundsService)).handle();
    expect(await statusOf()).toEqual({ status: 'failed', failureReason: 'limit' });
    expect(await orderStatus(order.id)).toBe('pending_payment');

    // The page stays open: another card succeeds there, and its callback pays the order.
    expect(await choose(page, 'success')).toEqual({ status: 303, result: 'webhook answered 200' });
    expect(await orderStatus(order.id)).toBe('paid');
    vi.restoreAllMocks();
  });

  /** Pays on the fake page, then staff cancel the paid order into `refund_pending`. */
  async function paidThenCancelled(provider: CardPaymentProvider) {
    const { order, attempt } = await pay(provider);
    let page = attempt.action.kind === 'redirect' ? attempt.action.url : '';
    if (attempt.action.kind === 'form') {
      const checkout = await fetch(attempt.action.action, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(attempt.action.fields).toString(),
        redirect: 'manual',
      });
      page = checkout.headers.get('location') ?? '';
    }
    expect((await choose(page, 'success')).result).toBe('webhook answered 200');
    await database.db.transaction(async (tx) => {
      const result = await app
        .get(OrdersService)
        .applyEvent(order.id, { type: 'cancel_requested', actor: 'staff' }, null, tx);
      if (!result.ok || result.to !== 'refund_pending') throw new Error('setup: not cancelled');
    });
    return order;
  }

  it.each(['monobank', 'liqpay'] as const)(
    '%s: refunds the whole payment through the real client; its reversed webhook changes nothing more (#255)',
    async (provider) => {
      const order = await paidThenCancelled(provider);
      const service = app.get(RefundsService);
      expect(await service.requestForOrder(order.id)).toBe(true);
      const [refund] = await database.db
        .select()
        .from(refunds)
        .where(eq(refunds.orderId, order.id));

      expect(await service.process(refund?.id ?? '')).toBe('succeeded');

      expect(await orderStatus(order.id)).toBe('refunded');
      // The fake sends the `reversed` webhook after answering: wait for the API to record it.
      await expect
        .poll(
          async () =>
            (
              await database.db
                .select({ outcome: paymentEvents.outcome, payload: paymentEvents.payload })
                .from(paymentEvents)
                .where(eq(paymentEvents.provider, provider))
            ).filter((row) => JSON.stringify(row.payload).includes('reversed')).length,
        )
        .toBeGreaterThanOrEqual(1);
      const all = await database.db.select().from(refunds).where(eq(refunds.orderId, order.id));
      expect(all).toMatchObject([{ id: refund?.id, reason: 'order', status: 'succeeded' }]);
    },
  );

  it('the fake LiqPay refuses a checkout form that was tampered with', async () => {
    const { attempt } = await pay('liqpay');
    if (attempt.action.kind !== 'form') throw new Error('LiqPay posts a form');
    const fields = { ...attempt.action.fields, signature: 'bm90IGl0' };

    const checkout = await fetch(attempt.action.action, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields).toString(),
      redirect: 'manual',
    });

    expect(checkout.status).toBe(400);
    expect(await checkout.text()).toContain('invalid_signature');
  });

  describe('the fake monobank behaves as the real one is documented (#198 L21)', () => {
    const api = (path: string, init: RequestInit = {}, token = 'fake-token') =>
      fetch(`${fakeUrl}/monobank/api/merchant${path}`, {
        ...init,
        headers: { 'content-type': 'application/json', 'x-token': token },
      });
    const status = async (invoiceId: string) =>
      (await (await api(`/invoice/status?invoiceId=${invoiceId}`)).json()) as Record<
        string,
        unknown
      >;

    it('refuses a wrong X-Token with 403', async () => {
      const response = await api('/invoice/status?invoiceId=x', {}, 'not-the-token');
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ errCode: 'FORBIDDEN' });
    });

    it('keeps a decline’s errCode in the status answer, with whole-second times', async () => {
      const { attempt } = await pay('monobank');
      if (attempt.action.kind !== 'redirect') throw new Error('monobank redirects');
      await choose(attempt.action.url, 'failure');
      const invoiceId = attempt.action.url.split('/').at(-1) ?? '';

      const answer = await status(invoiceId);

      expect(answer).toMatchObject({ status: 'failure', errCode: '59' });
      expect(String(answer.modifiedDate)).toMatch(/T\d{2}:\d{2}:\d{2}Z$/);
    });

    it('reports an unpaid invoice as expired once its validity has passed', async () => {
      const created = (await (
        await api('/invoice/create', {
          method: 'POST',
          body: JSON.stringify({
            amount: 100,
            ccy: 980,
            merchantPaymInfo: { reference: randomUUID() },
            validity: 1,
          }),
        })
      ).json()) as { invoiceId: string };
      expect((await status(created.invoiceId)).status).toBe('created');

      await new Promise((resolve) => setTimeout(resolve, 1_200));

      expect((await status(created.invoiceId)).status).toBe('expired');
    });
  });

  it('an expired monobank invoice is found by reconciliation, as with the real one', async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { order, attempt } = await pay('monobank');
    if (attempt.action.kind !== 'redirect') throw new Error('monobank redirects');
    expect((await choose(attempt.action.url, 'expired')).result).toContain('no webhook');
    const past = new Date(Date.now() - 3 * 60_000);
    await database.db
      .update(payments)
      .set({ createdAt: past, updatedAt: past })
      .where(eq(payments.id, attempt.paymentId));

    await new PaymentReconciliationJob(app.get(PaymentsService), app.get(RefundsService)).handle();

    const [row] = await database.db
      .select({ status: payments.status })
      .from(payments)
      .where(eq(payments.id, attempt.paymentId));
    expect(row?.status).toBe('expired');
    expect(await orderStatus(order.id)).toBe('pending_payment');
    vi.restoreAllMocks();
  });
});
