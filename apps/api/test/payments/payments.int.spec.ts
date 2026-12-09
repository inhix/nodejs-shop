import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { paymentAttemptSchema, problemDetailsSchema, sessionSchema } from '@shop/contracts';
import type { PaymentMethod } from '@shop/contracts';
import { eq } from 'drizzle-orm';
import { http, HttpResponse } from 'msw/http';
import { setupServer } from 'msw/node';
import type { SetupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { categories, products, productVariants } from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { orders } from '../../src/orders/orders.schema.js';
import { OrdersService } from '../../src/orders/orders.service.js';
import type { NewOrder, PlacedOrder } from '../../src/orders/orders.service.js';
import { payments } from '../../src/payments/payments.schema.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { startMigratedDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

const PASSWORD = 'correct horse battery staple';
const MONOBANK = 'https://monobank.test';
const TOKEN = 'test-merchant-token';

interface MonobankCall {
  readonly path: string;
  readonly token: string | null;
  readonly body: Record<string, unknown>;
}

describe('card payments through monobank (real Postgres, fake monobank)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let monobank: SetupServer;
  let variantId: string;
  let counter = 0;
  const calls: MonobankCall[] = [];
  /** What the fake monobank does next; tests change it. */
  let createReply: () => Response = () =>
    HttpResponse.json({
      invoiceId: `inv-${String((counter += 1))}`,
      pageUrl: `https://pay.mbnk.biz/inv-${String(counter)}`,
    });
  let removeReply: () => Response = () => new HttpResponse(null, { status: 200 });

  beforeAll(async () => {
    database = await startMigratedDatabase();
    app = await createApp(
      parseConfig({
        ...UNUSED_STORAGE,
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        DATABASE_URL: database.url,
        REDIS_URL: 'redis://127.0.0.1:1',
        CARD_PAYMENT_PROVIDERS: 'monobank',
        MONOBANK_TOKEN: TOKEN,
        MONOBANK_API_URL: MONOBANK,
        PUBLIC_API_URL: 'https://api.shop.test',
        STOREFRONT_URL: 'https://shop.test',
      }),
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    // After the containers: MSW also intercepts Node's http module, which Testcontainers uses.
    const record = async (request: Request, path: string) => {
      calls.push({
        path,
        token: request.headers.get('x-token'),
        body: (await request.json()) as Record<string, unknown>,
      });
    };
    monobank = setupServer(
      http.post(`${MONOBANK}/api/merchant/invoice/create`, async ({ request }) => {
        await record(request, 'create');
        return createReply();
      }),
      http.post(`${MONOBANK}/api/merchant/invoice/remove`, async ({ request }) => {
        await record(request, 'remove');
        return removeReply();
      }),
    );
    // Any other outgoing HTTP request fails the test, as for the HIBP mock.
    monobank.listen({ onUnhandledFrame: 'error' });
    variantId = await variant();
  });

  afterEach(() => {
    calls.length = 0;
    createReply = () =>
      HttpResponse.json({
        invoiceId: `inv-${String((counter += 1))}`,
        pageUrl: `https://pay.mbnk.biz/inv-${String(counter)}`,
      });
    removeReply = () => new HttpResponse(null, { status: 200 });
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
      .values({
        categoryId: category?.id ?? '',
        slug: `p-${randomUUID()}`,
        name: { uk: 'Кросівки' },
      })
      .returning();
    const [row] = await database.db
      .insert(productVariants)
      .values({ productId: product?.id ?? '', sku: `SKU-${randomUUID()}`, priceAmount: 125_000 })
      .returning();
    return row?.id ?? '';
  }

  async function customer(): Promise<{ id: string; token: string }> {
    const email = `buyer-${randomUUID()}@example.com`;
    const [user] = await database.db
      .insert(users)
      .values({
        email,
        passwordHash: await hashPassword(PASSWORD),
        firstName: 'Buyer',
        lastName: 'Test',
        role: 'customer',
      })
      .returning({ id: users.id });
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email, password: PASSWORD },
    });
    return { id: user?.id ?? '', token: sessionSchema.parse(login.json()).token };
  }

  function place(
    paymentMethod: PaymentMethod,
    values: Partial<NewOrder> = {},
  ): Promise<PlacedOrder> {
    return database.db.transaction((tx) =>
      app.get(OrdersService).placeOrder(
        {
          userId: null,
          paymentMethod,
          customer: { email: 'olena@example.com', phone: '+380501234567', name: 'Олена' },
          locale: 'uk',
          lines: [
            {
              variantId,
              productName: { uk: 'Кросівки' },
              sku: 'SNK',
              attributes: {},
              unitPriceAmount: 125_000,
              quantity: 2,
            },
          ],
          discountAmount: 0,
          shippingAmount: 0,
          paymentDueAt: paymentMethod === 'card' ? new Date(Date.now() + 30 * 60_000) : null,
          ...values,
        },
        tx,
      ),
    );
  }

  function pay(
    orderId: string,
    caller: { orderToken?: string; session?: string },
    options: { provider?: string; key?: string | null } = {},
  ) {
    const key = options.key === undefined ? randomUUID() : options.key;
    return app.inject({
      method: 'POST',
      url: `/store/orders/${orderId}/payments`,
      headers: {
        ...(key === null ? {} : { 'idempotency-key': key }),
        ...(caller.orderToken === undefined ? {} : { 'x-order-token': caller.orderToken }),
        ...(caller.session === undefined ? {} : { authorization: `Bearer ${caller.session}` }),
      },
      payload: { provider: options.provider ?? 'monobank' },
    });
  }

  const code = (response: { json: () => unknown }) =>
    problemDetailsSchema.parse(response.json()).code;

  async function paymentsOf(orderId: string) {
    return database.db
      .select()
      .from(payments)
      .where(eq(payments.orderId, orderId))
      .orderBy(payments.createdAt, payments.id);
  }

  describe('starting a payment', () => {
    it('creates a monobank invoice exactly as its docs describe, and returns its page', async () => {
      const order = await place('card');

      const response = await pay(order.id, { orderToken: order.accessToken });

      expect(response.statusCode).toBe(201);
      const attempt = paymentAttemptSchema.parse(response.json());
      expect(attempt).toMatchObject({
        provider: 'monobank',
        status: 'created',
        amount: { amount: 250_000, currency: 'UAH' },
        action: {
          kind: 'redirect',
          url: expect.stringMatching(/^https:\/\/pay\.mbnk\.biz\//) as string,
        },
      });
      expect(calls).toHaveLength(1);
      const [call] = calls;
      expect(call?.token).toBe(TOKEN);
      expect(call?.body).toMatchObject({
        amount: 250_000,
        ccy: 980,
        merchantPaymInfo: {
          reference: attempt.paymentId,
          destination: `Замовлення №${String(order.number)}`,
        },
        redirectUrl: `https://shop.test/orders/${order.id}`,
        webHookUrl: 'https://api.shop.test/webhooks/monobank',
        paymentType: 'debit',
      });
      // No basket (#169, decision 5), and the page closes 5 minutes before the order's deadline.
      expect(call?.body).not.toHaveProperty('merchantPaymInfo.basketOrder');
      const [orderRow] = await database.db.select().from(orders).where(eq(orders.id, order.id));
      const expectedValidity =
        ((orderRow?.paymentDueAt?.getTime() ?? 0) - 5 * 60_000 - Date.now()) / 1_000;
      expect(Number(call?.body.validity)).toBeGreaterThan(expectedValidity - 5);
      expect(Number(call?.body.validity)).toBeLessThanOrEqual(expectedValidity + 1);
      const [row] = await paymentsOf(order.id);
      expect(row).toMatchObject({
        method: 'card',
        provider: 'monobank',
        providerRef: expect.stringMatching(/^inv-/) as string,
      });
    });

    it('returns the same attempt for the same key, without asking monobank again', async () => {
      const order = await place('card');
      const key = randomUUID();

      const first = paymentAttemptSchema.parse(
        (await pay(order.id, { orderToken: order.accessToken }, { key })).json(),
      );
      const second = paymentAttemptSchema.parse(
        (await pay(order.id, { orderToken: order.accessToken }, { key })).json(),
      );

      expect(second).toEqual(first);
      expect(calls.filter((call) => call.path === 'create')).toHaveLength(1);
    });

    it('retires the earlier unpaid invoice when the customer starts again', async () => {
      const order = await place('card');
      const first = paymentAttemptSchema.parse(
        (await pay(order.id, { orderToken: order.accessToken })).json(),
      );
      const [firstRow] = await paymentsOf(order.id);

      const second = await pay(order.id, { orderToken: order.accessToken });

      expect(second.statusCode).toBe(201);
      expect(calls.find((call) => call.path === 'remove')?.body).toEqual({
        invoiceId: firstRow?.providerRef,
      });
      const rows = await paymentsOf(order.id);
      expect(
        rows.map((row) => [row.id === first.paymentId, row.status, row.failureReason]),
      ).toEqual([
        [true, 'failed', 'replaced'],
        [false, 'created', null],
      ]);
    });

    it('still starts the new attempt when retiring the old invoice fails', async () => {
      const order = await place('card');
      await pay(order.id, { orderToken: order.accessToken });
      removeReply = () => HttpResponse.json({ errCode: 'BAD_REQUEST' }, { status: 400 });

      expect((await pay(order.id, { orderToken: order.accessToken })).statusCode).toBe(201);
    });

    it('refuses while an attempt is being processed', async () => {
      const order = await place('card');
      await pay(order.id, { orderToken: order.accessToken });
      await database.db
        .update(payments)
        .set({ status: 'processing' })
        .where(eq(payments.orderId, order.id));

      const response = await pay(order.id, { orderToken: order.accessToken });

      expect(response.statusCode).toBe(409);
      expect(code(response)).toBe('payment_in_progress');
      expect(calls.filter((call) => call.path === 'create')).toHaveLength(1);
    });
  });

  describe('when monobank fails', () => {
    it.each([
      [
        'refuses',
        () => HttpResponse.json({ errCode: 'BAD_REQUEST', errText: 'echo' }, { status: 400 }),
      ],
      ['is down', () => HttpResponse.error()],
      ['answers nonsense', () => HttpResponse.json({ unexpected: true })],
    ])(
      'answers 503 when monobank %s, marks the attempt failed, and never retries',
      async (_case, reply) => {
        createReply = reply;
        const order = await place('card');
        const key = randomUUID();

        const response = await pay(order.id, { orderToken: order.accessToken }, { key });

        expect(response.statusCode).toBe(503);
        expect(code(response)).toBe('provider_unavailable');
        expect(calls.filter((call) => call.path === 'create')).toHaveLength(1);
        expect(await paymentsOf(order.id)).toMatchObject([
          { status: 'failed', failureReason: 'provider_unavailable' },
        ]);
        // The same key fails the same way; a new key is a new attempt.
        expect((await pay(order.id, { orderToken: order.accessToken }, { key })).statusCode).toBe(
          503,
        );
        expect(calls.filter((call) => call.path === 'create')).toHaveLength(1);
      },
    );
  });

  describe('refusing a payment', () => {
    it('refuses an order no longer waiting for payment, and a COD order', async () => {
      const paid = await place('card');
      await database.db.transaction((tx) =>
        app
          .get(OrdersService)
          .applyEvent(
            paid.id,
            { type: 'payment_succeeded', actor: 'system', amount: 250_000, currency: 'UAH' },
            null,
            tx,
          ),
      );
      const cod = await place('cod');

      for (const order of [paid, cod]) {
        const response = await pay(order.id, { orderToken: order.accessToken });
        expect(response.statusCode).toBe(409);
        expect(code(response)).toBe('order_not_payable');
      }
      expect(calls).toEqual([]);
    });

    it('refuses when the payment window is about to close', async () => {
      const order = await place('card', { paymentDueAt: new Date(Date.now() + 3 * 60_000) });
      const response = await pay(order.id, { orderToken: order.accessToken });
      expect(response.statusCode).toBe(409);
      expect(code(response)).toBe('payment_window_closing');
    });

    it('refuses a provider that is not offered', async () => {
      const order = await place('card');
      const response = await pay(
        order.id,
        { orderToken: order.accessToken },
        { provider: 'liqpay' },
      );
      expect(response.statusCode).toBe(409);
      expect(code(response)).toBe('provider_not_enabled');
    });

    it('needs an Idempotency-Key', async () => {
      const order = await place('card');
      const response = await pay(order.id, { orderToken: order.accessToken }, { key: null });
      expect(response.statusCode).toBe(400);
      expect(code(response)).toBe('idempotency_key_required');
    });
  });

  describe('who may pay', () => {
    it('lets a customer pay their own order, and nobody else', async () => {
      const owner = await customer();
      const other = await customer();
      const order = await place('card', { userId: owner.id });

      expect((await pay(order.id, { session: other.token })).statusCode).toBe(404);
      expect((await pay(order.id, {})).statusCode).toBe(404);
      expect((await pay(order.id, { session: owner.token })).statusCode).toBe(201);
    });

    it('lets a guest pay only with their own order’s token', async () => {
      const mine = await place('card');
      const theirs = await place('card');

      expect((await pay(mine.id, { orderToken: theirs.accessToken })).statusCode).toBe(404);
      expect((await pay(mine.id, { orderToken: 'not-a-token' })).statusCode).toBe(404);
      expect((await pay(mine.id, { orderToken: mine.accessToken })).statusCode).toBe(201);
    });
  });
});
