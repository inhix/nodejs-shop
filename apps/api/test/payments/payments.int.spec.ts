import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { paymentAttemptSchema, problemDetailsSchema, sessionSchema } from '@shop/contracts';
import type { PaymentMethod } from '@shop/contracts';
import { and, eq } from 'drizzle-orm';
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
import type { ProviderUpdate } from '../../src/payments/payment-provider.js';
import { payments } from '../../src/payments/payments.schema.js';
import { outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { PaymentRetiredInvoiceJob } from '../../src/payments/payment-retired-invoice.job.js';
import { PaymentsService } from '../../src/payments/payments.service.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { gate, waitForLockWaiters } from '../support/locks.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { pastSecondFactor } from '../support/second-factor.js';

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
  let createReply: () => Response | Promise<Response> = () =>
    HttpResponse.json({
      invoiceId: `inv-${String((counter += 1))}`,
      pageUrl: `https://pay.mbnk.biz/inv-${String(counter)}`,
    });
  let removeReply: () => Response = () => new HttpResponse(null, { status: 200 });

  beforeAll(async () => {
    database = await createTestDatabase();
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

  async function customer(
    role: 'customer' | 'staff' | 'admin' = 'customer',
  ): Promise<{ id: string; token: string }> {
    const email = `buyer-${randomUUID()}@example.com`;
    const [user] = await database.db
      .insert(users)
      .values({
        email,
        passwordHash: await hashPassword(PASSWORD),
        firstName: 'Buyer',
        lastName: 'Test',
        role,
      })
      .returning({ id: users.id });
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email, password: PASSWORD },
    });
    return {
      id: user?.id ?? '',
      token: await pastSecondFactor(database.db, sessionSchema.parse(login.json()).token),
    };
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

  /**
   * Runs `payments.remove_retired_invoice` for every `payment.failed` of this order, as the worker
   * does after the relay (#228). Built around the API's PaymentsService, as the worker builds it.
   */
  async function runRemovalJobs(orderId: string) {
    const job = new PaymentRetiredInvoiceJob(app.get(PaymentsService));
    const events = await database.db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.eventType, 'payment.failed'))
      .orderBy(outboxEvents.createdAt, outboxEvents.id);
    for (const event of events) {
      const envelope = job.schema.parse({
        eventId: event.id,
        type: event.eventType,
        aggregateType: event.aggregateType,
        aggregateId: event.aggregateId,
        occurredAt: event.createdAt.toISOString(),
        payload: event.payload,
      });
      if (envelope.payload.orderId === orderId) await job.handle(envelope);
    }
  }

  const removals = () => calls.filter((call) => call.path === 'remove').map((call) => call.body);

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
        redirectUrl: `https://shop.test/orders/${order.id}?from=bank`,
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
      // The customer's request never waits for monobank's removal (#228, V1)...
      expect(removals()).toEqual([]);
      // ...the queued job removes the old invoice after commit.
      await runRemovalJobs(order.id);
      expect(removals()).toEqual([{ invoiceId: firstRow?.providerRef }]);
      const rows = await paymentsOf(order.id);
      expect(
        rows.map((row) => [row.id === first.paymentId, row.status, row.failureReason]),
      ).toEqual([
        [true, 'failed', 'replaced'],
        [false, 'created', null],
      ]);
    });

    it('tells the outbox about every failure, with its reason (#185 J12)', async () => {
      const order = await place('card');
      const first = paymentAttemptSchema.parse(
        (await pay(order.id, { orderToken: order.accessToken })).json(),
      );
      await pay(order.id, { orderToken: order.accessToken });
      createReply = () => HttpResponse.error();
      const outage = await pay(order.id, { orderToken: order.accessToken });
      expect(outage.statusCode).toBe(503);
      const [, , third] = await paymentsOf(order.id);

      const reasons = async (paymentId: string) =>
        (
          await database.db
            .select({ type: outboxEvents.eventType, payload: outboxEvents.payload })
            .from(outboxEvents)
            .where(eq(outboxEvents.aggregateId, paymentId))
        ).map((event) => [event.type, (event.payload as { failureReason: string }).failureReason]);
      expect(await reasons(first.paymentId)).toEqual([['payment.failed', 'replaced']]);
      expect(await reasons(third?.id ?? '')).toEqual([['payment.failed', 'provider_unavailable']]);
    });

    it('still starts the new attempt when retiring the old invoice fails', async () => {
      const order = await place('card');
      await pay(order.id, { orderToken: order.accessToken });
      removeReply = () => HttpResponse.json({ errCode: 'BAD_REQUEST' }, { status: 400 });

      expect((await pay(order.id, { orderToken: order.accessToken })).statusCode).toBe(201);
      // The request made no removal call (#228, V1); the job then asks, and a refusal ends it
      // without an error (#228, Q3): the new attempt is the open one (#181 T6).
      expect(calls.map((call) => call.path)).toEqual(['create', 'create']);
      await runRemovalJobs(order.id);
      expect(calls.map((call) => call.path)).toEqual(['create', 'create', 'remove']);
      expect((await paymentsOf(order.id)).map((row) => [row.status, row.failureReason])).toEqual([
        ['failed', 'replaced'],
        ['created', null],
      ]);
    });

    it('allows 10 attempts per order, then refuses without calling monobank (#181 G11)', async () => {
      const order = await place('card');
      for (let i = 0; i < 10; i += 1) {
        expect((await pay(order.id, { orderToken: order.accessToken })).statusCode).toBe(201);
      }
      const creates = calls.filter((call) => call.path === 'create').length;

      const eleventh = await pay(order.id, { orderToken: order.accessToken });

      expect(eleventh.statusCode).toBe(409);
      expect(code(eleventh)).toBe('too_many_attempts');
      expect(calls.filter((call) => call.path === 'create')).toHaveLength(creates);
      expect(await paymentsOf(order.id)).toHaveLength(10);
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
        // Documented on every 503 (#185, J7); the new try needs a new key.
        expect(response.headers['retry-after']).toBe('30');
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

    it('refuses a page that would live under 10 minutes, without calling monobank (#226 P1)', async () => {
      // Closing 5 min before the deadline, this page would have 9 minutes.
      const order = await place('card', { paymentDueAt: new Date(Date.now() + 14 * 60_000) });

      const response = await pay(order.id, { orderToken: order.accessToken });

      expect(response.statusCode).toBe(409);
      expect(code(response)).toBe('payment_window_closing');
      expect(calls).toEqual([]);
    });

    it('gives a page at least 10 minutes, closing 5 before the deadline (#226 P1)', async () => {
      const dueAt = new Date(Date.now() + 16 * 60_000);
      const order = await place('card', { paymentDueAt: dueAt });

      const response = await pay(order.id, { orderToken: order.accessToken });

      expect(response.statusCode).toBe(201);
      const expiresAt = Date.parse(paymentAttemptSchema.parse(response.json()).expiresAt);
      expect(expiresAt).toBe(dueAt.getTime() - 5 * 60_000);
      expect(expiresAt - Date.now()).toBeGreaterThanOrEqual(10 * 60_000);
      const [call] = calls;
      expect(call?.body).toMatchObject({ validity: expect.any(Number) as number });
      expect((call?.body as { validity: number }).validity).toBeGreaterThanOrEqual(10 * 60);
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

  describe('racing other changes to the same order (#181)', () => {
    type Tx = Parameters<Parameters<MigratedDatabase['db']['transaction']>[0]>[0];

    /** Runs `work` in a transaction kept open, with its locks held, until `release`. */
    async function holdTransaction(work: (tx: Tx) => Promise<unknown>) {
      const held = gate();
      const ready = gate();
      const done = database.db.transaction(async (tx) => {
        await work(tx);
        ready.open();
        await held.opened;
      });
      await Promise.race([ready.opened, done]);
      return { release: held.open, done };
    }

    /** monobank's next `invoice/create` answers only when the test opens the gate. */
    function holdNextCreate(reply?: () => Response) {
      const held = gate();
      const answer = createReply;
      let first = true;
      createReply = async () => {
        if (!first) return answer();
        first = false;
        await held.opened;
        return (reply ?? answer)();
      };
      return held;
    }

    async function untilCreateCalled(count = 1) {
      while (calls.filter((call) => call.path === 'create').length < count) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }

    const creates = () => calls.filter((call) => call.path === 'create');

    const providerUpdate = (
      providerRef: string,
      status: ProviderUpdate['status'],
    ): ProviderUpdate => ({
      provider: 'monobank',
      providerRef,
      status,
      modifiedAt: new Date(),
      amount: 250_000,
      currency: 'UAH',
      failureReason: status === 'failed' ? 'card_declined' : null,
      dedupKey: randomUUID(),
      payload: {},
    });

    it('a webhook making the old attempt processing meanwhile: refuses and leaves it (G1)', async () => {
      const order = await place('card');
      const first = paymentAttemptSchema.parse(
        (await pay(order.id, { orderToken: order.accessToken })).json(),
      );
      const webhook = await holdTransaction(async (tx) => {
        await tx.select().from(payments).where(eq(payments.id, first.paymentId)).for('update');
        await tx
          .update(payments)
          .set({ status: 'processing' })
          .where(eq(payments.id, first.paymentId));
      });

      const second = pay(order.id, { orderToken: order.accessToken });
      await waitForLockWaiters(database.db);
      webhook.release();
      await webhook.done;
      const response = await second;

      expect(response.statusCode).toBe(409);
      expect(code(response)).toBe('payment_in_progress');
      expect(await paymentsOf(order.id)).toMatchObject([
        { id: first.paymentId, status: 'processing', failureReason: null },
      ]);
      expect(creates()).toHaveLength(1);
    });

    it('a webhook committing a success meanwhile: refuses, and the success stands (G1, G6)', async () => {
      const order = await place('card');
      const first = paymentAttemptSchema.parse(
        (await pay(order.id, { orderToken: order.accessToken })).json(),
      );
      const webhook = await holdTransaction(async (tx) => {
        await tx.select().from(payments).where(eq(payments.id, first.paymentId)).for('update');
        await tx
          .update(payments)
          .set({ status: 'succeeded' })
          .where(eq(payments.id, first.paymentId));
        await app
          .get(OrdersService)
          .applyEvent(
            order.id,
            { type: 'payment_succeeded', actor: 'system', amount: 250_000, currency: 'UAH' },
            null,
            tx,
          );
      });

      const second = pay(order.id, { orderToken: order.accessToken });
      await waitForLockWaiters(database.db);
      webhook.release();
      await webhook.done;
      const response = await second;

      expect(response.statusCode).toBe(409);
      expect(code(response)).toBe('order_not_payable');
      expect(await paymentsOf(order.id)).toMatchObject([
        { id: first.paymentId, status: 'succeeded', failureReason: null },
      ]);
      expect(calls.map((call) => call.path)).toEqual(['create']);
    });

    it('gives out no page while an earlier, declined one is just paying the order (#484 X5)', async () => {
      const order = await place('card');
      await pay(order.id, { orderToken: order.accessToken });
      const [declined] = await paymentsOf(order.id);
      const service = app.get(PaymentsService);
      const ref = declined?.providerRef ?? '';
      // Closed already, so a new attempt has no open one to wait for.
      await service.applyUpdate(providerUpdate(ref, 'failed'));
      calls.length = 0;
      // The success stops at the order's row, after it looked for other open pages to close.
      const row = await holdTransaction((tx) =>
        tx.select().from(orders).where(eq(orders.id, order.id)).for('update'),
      );
      const success = service.applyUpdate(providerUpdate(ref, 'succeeded'));
      await waitForLockWaiters(database.db);

      const attempt = pay(order.id, { orderToken: order.accessToken });
      await waitForLockWaiters(database.db, 2);
      row.release();
      await row.done;

      expect(await success).toBe('applied');
      expect(code(await attempt)).toBe('order_not_payable');
      expect(calls).toEqual([]);
      expect((await paymentsOf(order.id)).map((payment) => payment.status)).toEqual(['succeeded']);
    });

    it.each([
      ['cancelled', { type: 'cancel_requested', actor: 'customer' }],
      ['switched to COD', { type: 'switched_to_cod', actor: 'customer' }],
    ] as const)(
      'an order %s while the attempt waited for the lock: refuses, invoices nothing (G6)',
      async (_case, event) => {
        const order = await place('card');
        const other = await holdTransaction(async (tx) => {
          await app.get(PaymentsService).lockOrderPayments(order.id, tx);
          await app.get(OrdersService).applyEvent(order.id, event, null, tx);
        });

        const attempt = pay(order.id, { orderToken: order.accessToken });
        await waitForLockWaiters(database.db);
        other.release();
        await other.done;
        const response = await attempt;

        expect(response.statusCode).toBe(409);
        expect(code(response)).toBe('order_not_payable');
        expect(calls).toEqual([]);
        expect(await paymentsOf(order.id)).toEqual([]);
      },
    );

    it('an attempt retired while monobank answered is not handed out, and its invoice goes (G7, G9)', async () => {
      const order = await place('card');
      const held = holdNextCreate();
      const firstKey = randomUUID();
      const first = pay(order.id, { orderToken: order.accessToken }, { key: firstKey });
      await untilCreateCalled();

      const second = await pay(order.id, { orderToken: order.accessToken });
      expect(second.statusCode).toBe(201);
      held.open();
      const late = await first;

      expect(late.statusCode).toBe(409);
      expect(code(late)).toBe('attempt_retired');
      const rows = await paymentsOf(order.id);
      expect(rows.map((row) => [row.status, row.failureReason])).toEqual([
        ['failed', 'replaced'],
        ['created', null],
      ]);
      // Its reference is kept, so a payment there could still be found; the queued job removes
      // the invoice, and no request did (#228, V1).
      expect(rows[0]?.providerRef).toMatch(/^inv-/);
      expect(removals()).toEqual([]);
      await runRemovalJobs(order.id);
      expect(removals()).toEqual([{ invoiceId: rows[0]?.providerRef }]);
      // Its key never hands the page out again.
      const replay = await pay(order.id, { orderToken: order.accessToken }, { key: firstKey });
      expect(replay.statusCode).toBe(409);
      expect(code(replay)).toBe('attempt_retired');
      expect(creates()).toHaveLength(2);
    });

    describe('removing retired invoices (#228)', () => {
      const service = () => app.get(PaymentsService);

      it('waits for the reference of an attempt retired while monobank answered (Q2)', async () => {
        const order = await place('card');
        const held = holdNextCreate();
        const first = pay(order.id, { orderToken: order.accessToken });
        await untilCreateCalled();
        expect((await pay(order.id, { orderToken: order.accessToken })).statusCode).toBe(201);
        const [retired] = await paymentsOf(order.id);

        // Its call is still running: no reference to remove yet, so the job asks to be retried.
        await expect(service().removeRetiredInvoice(retired?.id ?? '')).rejects.toThrow(
          'no provider reference yet',
        );
        expect(removals()).toEqual([]);

        held.open();
        expect((await first).statusCode).toBe(409);
        const [stored] = await paymentsOf(order.id);
        expect(await service().removeRetiredInvoice(retired?.id ?? '')).toBe('removed');
        expect(removals()).toEqual([{ invoiceId: stored?.providerRef }]);
      });

      it('gives up on an attempt that never got a reference, once its call must be over', async () => {
        const order = await place('card');
        const held = holdNextCreate();
        const pending = pay(order.id, { orderToken: order.accessToken });
        await untilCreateCalled();
        expect((await pay(order.id, { orderToken: order.accessToken })).statusCode).toBe(201);
        const [retired] = await paymentsOf(order.id);
        // Its request crashed long ago, say: 31 s since the attempt started.
        await database.db
          .update(payments)
          .set({ createdAt: new Date(Date.now() - 31_000) })
          .where(eq(payments.id, retired?.id ?? ''));

        expect(await service().removeRetiredInvoice(retired?.id ?? '')).toBe('skipped');
        expect(removals()).toEqual([]);
        held.open();
        expect((await pending).statusCode).toBe(409);
      });

      it.each([
        ['does not answer', () => HttpResponse.error()],
        ['fails (5xx)', () => HttpResponse.json({ errCode: 'INTERNAL' }, { status: 500 })],
        ['is overloaded (429)', () => HttpResponse.json({ errCode: 'TOO_MANY' }, { status: 429 })],
      ])('retries while monobank %s (Q3)', async (_case, reply) => {
        const order = await place('card');
        await pay(order.id, { orderToken: order.accessToken });
        await pay(order.id, { orderToken: order.accessToken });
        const [retired] = await paymentsOf(order.id);
        removeReply = reply;

        await expect(service().removeRetiredInvoice(retired?.id ?? '')).rejects.toThrow();

        removeReply = () => new HttpResponse(null, { status: 200 });
        expect(await service().removeRetiredInvoice(retired?.id ?? '')).toBe('removed');
      });

      it('ends without an error when monobank refuses (4xx, Q3)', async () => {
        const order = await place('card');
        await pay(order.id, { orderToken: order.accessToken });
        await pay(order.id, { orderToken: order.accessToken });
        const [retired] = await paymentsOf(order.id);
        removeReply = () => HttpResponse.json({ errCode: 'BAD_REQUEST' }, { status: 400 });

        expect(await service().removeRetiredInvoice(retired?.id ?? '')).toBe('refused');
        expect(removals()).toEqual([{ invoiceId: retired?.providerRef }]);
      });

      it('leaves alone a failure that is not a retirement: no invoice call', async () => {
        const order = await place('card');
        createReply = () => HttpResponse.error();
        expect((await pay(order.id, { orderToken: order.accessToken })).statusCode).toBe(503);
        const [failed] = await paymentsOf(order.id);
        expect(failed).toMatchObject({ status: 'failed', failureReason: 'provider_unavailable' });

        await runRemovalJobs(order.id);

        expect(await service().removeRetiredInvoice(failed?.id ?? '')).toBe('skipped');
        expect(removals()).toEqual([]);
      });
    });

    it('a repeated key of an attempt retired earlier is refused, not its page (G9)', async () => {
      const order = await place('card');
      const key = randomUUID();
      await pay(order.id, { orderToken: order.accessToken }, { key });
      await pay(order.id, { orderToken: order.accessToken });

      const replay = await pay(order.id, { orderToken: order.accessToken }, { key });

      expect(replay.statusCode).toBe(409);
      expect(code(replay)).toBe('attempt_retired');
    });

    it('a provider failure after the attempt was retired keeps the retirement reason (G10)', async () => {
      const order = await place('card');
      const held = holdNextCreate(() => HttpResponse.error());
      const first = pay(order.id, { orderToken: order.accessToken });
      await untilCreateCalled();
      expect((await pay(order.id, { orderToken: order.accessToken })).statusCode).toBe(201);
      held.open();

      expect((await first).statusCode).toBe(503);
      expect((await paymentsOf(order.id)).map((row) => [row.status, row.failureReason])).toEqual([
        ['failed', 'replaced'],
        ['created', null],
      ]);
    });

    it.each([
      ['succeeded', null],
      ['failed', 'replaced'],
    ] as const)(
      'a retired attempt the provider later reports %s has failure reason %s (G10)',
      async (status, reason) => {
        const order = await place('card');
        await pay(order.id, { orderToken: order.accessToken });
        await pay(order.id, { orderToken: order.accessToken });
        const [retired] = await paymentsOf(order.id);

        await app
          .get(PaymentsService)
          .applyUpdate(providerUpdate(retired?.providerRef ?? '', status));

        const [after] = await paymentsOf(order.id);
        expect(after).toMatchObject({ status, failureReason: reason });
      },
    );

    it('the same key twice at once: one invoice; the repeat is told it is in progress (T3, G9)', async () => {
      const order = await place('card');
      const key = randomUUID();
      const held = holdNextCreate();
      const lock = await holdTransaction((tx) =>
        app.get(PaymentsService).lockOrderPayments(order.id, tx),
      );
      // Both get past the key lookup before either has inserted, then queue for the lock.
      const both = [
        pay(order.id, { orderToken: order.accessToken }, { key }),
        pay(order.id, { orderToken: order.accessToken }, { key }),
      ];
      await waitForLockWaiters(database.db, 2);
      lock.release();
      await lock.done;

      // The loser's insert hits the unique key and answers while the winner waits on monobank.
      const loser = await Promise.race(both);
      expect(loser.statusCode).toBe(409);
      expect(code(loser)).toBe('payment_in_progress');
      held.open();
      const answers = await Promise.all(both);
      expect(answers.map((answer) => answer.statusCode).sort()).toEqual([201, 409]);
      const winner = answers.find((answer) => answer.statusCode === 201);

      expect(await paymentsOf(order.id)).toHaveLength(1);
      expect(creates()).toHaveLength(1);
      const again = await pay(order.id, { orderToken: order.accessToken }, { key });
      expect(again.statusCode).toBe(201);
      expect(again.json()).toEqual(winner?.json());
    });

    it('a repeat of an attempt left without a page answers 503 once its call must be over (#226 P2)', async () => {
      const order = await place('card');
      const key = randomUUID();
      // The first request waits on monobank, as one that crashed there would leave its row.
      const held = holdNextCreate();
      const first = pay(order.id, { orderToken: order.accessToken }, { key });
      await untilCreateCalled();

      // Within the provider call's time: still in progress.
      const early = await pay(order.id, { orderToken: order.accessToken }, { key });
      expect(early.statusCode).toBe(409);
      expect(code(early)).toBe('payment_in_progress');

      // 31 s later the call has timed out or its request is gone: no page will come.
      await database.db
        .update(payments)
        .set({ createdAt: new Date(Date.now() - 31_000) })
        .where(eq(payments.orderId, order.id));
      const late = await pay(order.id, { orderToken: order.accessToken }, { key });
      expect(late.statusCode).toBe(503);
      expect(code(late)).toBe('provider_unavailable');
      // An answer only: the row is left for the next attempt or reconciliation to settle.
      expect(await paymentsOf(order.id)).toMatchObject([
        { status: 'created', paymentAction: null },
      ]);
      expect(creates()).toHaveLength(1);

      held.open();
      expect((await first).statusCode).toBe(201);
    });

    it('a payment on an older page closes the newer one, whose invoice then goes (#198 L2)', async () => {
      const order = await place('card');
      const first = paymentAttemptSchema.parse(
        (await pay(order.id, { orderToken: order.accessToken })).json(),
      );
      const second = paymentAttemptSchema.parse(
        (await pay(order.id, { orderToken: order.accessToken })).json(),
      );
      const [old, newer] = await paymentsOf(order.id);
      calls.length = 0;

      // The customer pays on the first, retired page after all.
      await app
        .get(PaymentsService)
        .applyUpdate(providerUpdate(old?.providerRef ?? '', 'succeeded'));

      const rows = await paymentsOf(order.id);
      expect(rows.map((row) => [row.id, row.status, row.failureReason])).toEqual([
        [first.paymentId, 'succeeded', null],
        [second.paymentId, 'failed', 'order_paid'],
      ]);
      // No call from the webhook's transaction; the job consuming the newer page's
      // `payment.failed` removes it, and skips the older one, paid after all (#228, V1).
      expect(calls).toEqual([]);
      await runRemovalJobs(order.id);
      expect(removals()).toEqual([{ invoiceId: newer?.providerRef }]);
      // Its key no longer hands the page out.
      expect(code(await pay(order.id, { orderToken: order.accessToken }))).toBe(
        'order_not_payable',
      );
    });

    it('leaves a newer page in processing alone when an older one pays the order (#198 L2)', async () => {
      const order = await place('card');
      await pay(order.id, { orderToken: order.accessToken });
      await pay(order.id, { orderToken: order.accessToken });
      const [old, newer] = await paymentsOf(order.id);
      await database.db
        .update(payments)
        .set({ status: 'processing' })
        .where(eq(payments.id, newer?.id ?? ''));

      await app
        .get(PaymentsService)
        .applyUpdate(providerUpdate(old?.providerRef ?? '', 'succeeded'));

      expect((await paymentsOf(order.id)).map((row) => row.status)).toEqual([
        'succeeded',
        'processing',
      ]);
    });

    it('counts only attempts that reached a page, after checking for one in progress (#198 L10)', async () => {
      const order = await place('card');
      // Ten provider outages: no page was shown, so none counts against the limit.
      await database.db.insert(payments).values(
        Array.from({ length: 10 }, () => ({
          orderId: order.id,
          method: 'card' as const,
          provider: 'monobank' as const,
          status: 'failed' as const,
          failureReason: 'provider_unavailable',
          amount: 250_000,
          currency: 'UAH',
          idempotencyKey: randomUUID(),
          expiresAt: new Date(Date.now() + 20 * 60_000),
        })),
      );
      expect((await pay(order.id, { orderToken: order.accessToken })).statusCode).toBe(201);

      // At the limit, an attempt in progress still answers as one.
      for (let i = 0; i < 9; i += 1) await pay(order.id, { orderToken: order.accessToken });
      await database.db
        .update(payments)
        .set({ status: 'processing' })
        .where(and(eq(payments.orderId, order.id), eq(payments.status, 'created')));
      const busy = await pay(order.id, { orderToken: order.accessToken });
      expect(busy.statusCode).toBe(409);
      expect(code(busy)).toBe('payment_in_progress');
    });

    it('refuses the same key with another provider (#198 L10)', async () => {
      const order = await place('card');
      const key = randomUUID();
      await pay(order.id, { orderToken: order.accessToken }, { key });

      const other = await pay(
        order.id,
        { orderToken: order.accessToken },
        { key, provider: 'liqpay' },
      );

      expect(other.statusCode).toBe(422);
      expect(code(other)).toBe('idempotency_key_reused');
    });

    it('the same key on two orders starts two attempts (T2)', async () => {
      const key = randomUUID();
      const one = await place('card');
      const two = await place('card');

      const first = await pay(one.id, { orderToken: one.accessToken }, { key });
      const second = await pay(two.id, { orderToken: two.accessToken }, { key });

      expect([first.statusCode, second.statusCode]).toEqual([201, 201]);
      expect(paymentAttemptSchema.parse(first.json()).paymentId).not.toBe(
        paymentAttemptSchema.parse(second.json()).paymentId,
      );
      expect(creates()).toHaveLength(2);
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

    it('refuses staff sessions and strangers without creating an attempt or calling monobank', async () => {
      const owner = await customer();
      const order = await place('card', { userId: owner.id });
      const guest = await place('card');
      const callsBefore = calls.length;

      for (const role of ['customer', 'staff', 'admin'] as const) {
        const { token } = await customer(role);
        for (const orderId of [order.id, guest.id]) {
          const refused = await pay(orderId, { session: token });
          expect(refused.statusCode, `${role} ${orderId}`).toBe(404);
          expect(code(refused)).toBe('not_found');
        }
      }
      // A customer's order has no token: a guest order's token does not open it.
      expect((await pay(order.id, { orderToken: guest.accessToken })).statusCode).toBe(404);

      expect(calls.length).toBe(callsBefore);
      expect(await paymentsOf(order.id)).toEqual([]);
      expect(await paymentsOf(guest.id)).toEqual([]);
    });
  });
});
