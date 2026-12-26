import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { orderSchema, problemDetailsSchema, sessionSchema } from '@shop/contracts';
import type { PaymentMethod, PickupPointKind } from '@shop/contracts';
import { and, eq } from 'drizzle-orm';
import { http, HttpResponse } from 'msw/http';
import { setupServer } from 'msw/node';
import type { SetupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { categories, products, productVariants } from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { stockLevels } from '../../src/inventory/inventory.schema.js';
import { InventoryService } from '../../src/inventory/inventory.service.js';
import { orders } from '../../src/orders/orders.schema.js';
import { OrdersService } from '../../src/orders/orders.service.js';
import type { PlacedOrder } from '../../src/orders/orders.service.js';
import { payments } from '../../src/payments/payments.schema.js';
import { PaymentsService } from '../../src/payments/payments.service.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { gate, waitForLockWaiters } from '../support/locks.js';
import { addPickupPoint } from '../support/pickup-points.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { pastSecondFactor } from '../support/second-factor.js';

const MONOBANK = 'https://monobank.test';
const PASSWORD = 'correct horse battery staple';
const TOTAL = 90_000;
const MINUTE_MS = 60_000;

describe('cancel and switch to COD (real Postgres, fake monobank)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let monobank: SetupServer;
  const removed: string[] = [];

  beforeAll(async () => {
    database = await createTestDatabase();
    monobank = setupServer(
      http.post(`${MONOBANK}/api/merchant/invoice/remove`, async ({ request }) => {
        removed.push(((await request.json()) as { invoiceId: string }).invoiceId);
        return new HttpResponse(null);
      }),
      http.get(`${MONOBANK}/api/merchant/pubkey`, () => HttpResponse.json({ key: 'eA==' })),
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
  });

  afterEach(() => {
    removed.length = 0;
  });

  afterAll(async () => {
    monobank.close();
    await app.close();
    await database.stop();
  });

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

  async function customer(
    role: 'customer' | 'staff' | 'admin' = 'customer',
  ): Promise<{ id: string; session: string }> {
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
      session: await pastSecondFactor(database.db, sessionSchema.parse(login.json()).token),
    };
  }

  /** A reserved order for one item, placed the way checkout does (COD gets its payment row). */
  async function place(
    paymentMethod: PaymentMethod,
    options: { userId?: string; phone?: string; variantId?: string } = {},
  ): Promise<PlacedOrder & { variantId: string }> {
    const variantId = options.variantId ?? (await variant());
    const placed = await database.db.transaction(async (tx) => {
      const order = await app.get(OrdersService).placeOrder(
        {
          userId: options.userId ?? null,
          paymentMethod,
          customer: {
            email: 'olena@example.com',
            phone: options.phone ?? '+380501234567',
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
          paymentDueAt: paymentMethod === 'card' ? new Date(Date.now() + 30 * MINUTE_MS) : null,
        },
        tx,
      );
      await app.get(InventoryService).reserve(order.id, [{ variantId, quantity: 1 }], tx);
      if (paymentMethod === 'cod') {
        await app.get(PaymentsService).createCodPayment(order.id, TOTAL, tx);
      }
      return order;
    });
    return { ...placed, variantId };
  }

  /** Gives the order a delivery, as checkout snapshots it. */
  async function sendTo(orderId: string, kind: PickupPointKind) {
    const point = await addPickupPoint(database.db, { kind });
    await database.db
      .update(orders)
      .set({
        pickupPointId: point.id,
        deliverySnapshot: {
          carrier: 'nova_poshta',
          kind,
          number: '1',
          name: 'Точка видачі №1',
          shortAddress: 'Київ, вул. Пирогівський шлях, 135',
          city: 'Київ',
          region: 'Київська',
        },
      })
      .where(eq(orders.id, orderId));
  }

  /** A monobank attempt for the order, in `status`. */
  async function attempt(orderId: string, status: 'created' | 'processing' = 'created') {
    const [row] = await database.db
      .insert(payments)
      .values({
        orderId,
        method: 'card',
        provider: 'monobank',
        providerRef: `inv-${randomUUID()}`,
        status,
        amount: TOTAL,
        currency: 'UAH',
        idempotencyKey: randomUUID(),
        expiresAt: new Date(Date.now() + 20 * MINUTE_MS),
      })
      .returning();
    if (row === undefined) throw new Error('attempt not inserted');
    return row;
  }

  function act(
    action: 'cancel' | 'switch-to-cod',
    orderId: string,
    caller: { orderToken?: string; session?: string },
  ) {
    return app.inject({
      method: 'POST',
      url: `/store/orders/${orderId}/${action}?locale=uk`,
      headers: {
        ...(caller.orderToken === undefined ? {} : { 'x-order-token': caller.orderToken }),
        ...(caller.session === undefined ? {} : { authorization: `Bearer ${caller.session}` }),
      },
    });
  }

  const code = (response: { json: () => unknown }) =>
    problemDetailsSchema.parse(response.json()).code;

  async function stock(variantId: string) {
    const [row] = await database.db
      .select({ reserved: stockLevels.reserved })
      .from(stockLevels)
      .where(eq(stockLevels.variantId, variantId));
    return row?.reserved;
  }

  async function paymentsOf(orderId: string) {
    return database.db
      .select({
        method: payments.method,
        status: payments.status,
        failureReason: payments.failureReason,
      })
      .from(payments)
      .where(eq(payments.orderId, orderId));
  }

  describe('cancel', () => {
    it('a guest cancels an unpaid card order: stock released, the payment page closed', async () => {
      const order = await place('card');
      const open = await attempt(order.id);

      const response = await act('cancel', order.id, { orderToken: order.accessToken ?? '' });

      expect(response.statusCode).toBe(200);
      expect(orderSchema.parse(response.json()).status).toBe('cancelled');
      expect(await stock(order.variantId)).toBe(0);
      expect(await paymentsOf(order.id)).toEqual([
        { method: 'card', status: 'failed', failureReason: 'order_cancelled' },
      ]);
      // The customer's request made no provider call; the queued job removes the invoice (#228).
      expect(removed).toEqual([]);
      expect(await app.get(PaymentsService).removeRetiredInvoice(open.id)).toBe('removed');
      expect(removed).toEqual([open.providerRef]);
    });

    it('a customer cancels their confirmed COD order; its COD payment row is left alone', async () => {
      const buyer = await customer();
      const order = await place('cod', { userId: buyer.id });

      const response = await act('cancel', order.id, { session: buyer.session });

      expect(response.statusCode).toBe(200);
      expect(orderSchema.parse(response.json()).status).toBe('cancelled');
      expect(await stock(order.variantId)).toBe(0);
      // Not a failed collection: Nova Poshta never had the parcel (#182, H6).
      expect(await paymentsOf(order.id)).toEqual([
        { method: 'cod', status: 'created', failureReason: null },
      ]);
      expect(removed).toEqual([]);
    });

    it('cancelling again answers the cancelled order and changes nothing', async () => {
      const order = await place('card');
      await act('cancel', order.id, { orderToken: order.accessToken ?? '' });

      const again = await act('cancel', order.id, { orderToken: order.accessToken ?? '' });

      expect(again.statusCode).toBe(200);
      expect(orderSchema.parse(again.json()).status).toBe('cancelled');
      expect(await stock(order.variantId)).toBe(0);
    });

    it('refuses while a payment is being processed', async () => {
      const order = await place('card');
      await attempt(order.id, 'processing');

      const response = await act('cancel', order.id, { orderToken: order.accessToken ?? '' });

      expect(response.statusCode).toBe(409);
      expect(code(response)).toBe('payment_in_progress');
      expect(await stock(order.variantId)).toBe(1);
    });

    it('refuses a paid order: that goes through staff and a refund', async () => {
      const order = await place('card');
      await database.db
        .update(orders)
        .set({ status: 'paid', paymentDueAt: null })
        .where(eq(orders.id, order.id));

      const response = await act('cancel', order.id, { orderToken: order.accessToken ?? '' });

      expect(response.statusCode).toBe(409);
      expect(code(response)).toBe('order_not_cancellable');
    });

    it('a payment that lands first wins; the cancel is refused and the stock stays (#198 TL1)', async () => {
      // The real webhook path against the real cancel: the test holds the order row until both
      // are queued, the webhook first (on the order row), the cancel behind it (on the attempt).
      const order = await place('card');
      const paying = await attempt(order.id, 'processing');
      const held = gate();
      const locked = gate();
      const holder = database.db.transaction(async (tx) => {
        await tx.select().from(orders).where(eq(orders.id, order.id)).for('update');
        locked.open();
        await held.opened;
      });
      await locked.opened;

      const webhook = app.get(PaymentsService).applyUpdate({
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
      await waitForLockWaiters(database.db, 1);
      const cancelling = act('cancel', order.id, { orderToken: order.accessToken ?? '' });
      await waitForLockWaiters(database.db, 2);
      held.open();
      const [, outcome, response] = await Promise.all([holder, webhook, cancelling]);

      expect(outcome).toBe('applied');
      expect(response.statusCode).toBe(409);
      expect(code(response)).toBe('order_not_cancellable');
      expect(await stock(order.variantId)).toBe(1);
      const [row] = await database.db.select().from(payments).where(eq(payments.id, paying.id));
      expect(row).toMatchObject({ status: 'succeeded', excessReason: null });
    });
  });

  describe('racing other changes (#182 TH5, TH7)', () => {
    it('a switch to COD that loses to a payment is refused and adds no COD payment (TH5)', async () => {
      const order = await place('card');
      const paying = await attempt(order.id, 'processing');
      const held = gate();
      const locked = gate();
      const holder = database.db.transaction(async (tx) => {
        await tx.select().from(orders).where(eq(orders.id, order.id)).for('update');
        locked.open();
        await held.opened;
      });
      await locked.opened;

      // The webhook queues on the order row; the switch queues behind it on the attempt.
      const webhook = app.get(PaymentsService).applyUpdate({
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
      await waitForLockWaiters(database.db, 1);
      const switching = act('switch-to-cod', order.id, { orderToken: order.accessToken ?? '' });
      await waitForLockWaiters(database.db, 2);
      held.open();
      const [, , response] = await Promise.all([holder, webhook, switching]);

      expect(response.statusCode).toBe(409);
      expect(code(response)).toBe('order_not_switchable');
      expect(await paymentsOf(order.id)).toEqual([
        { method: 'card', status: 'succeeded', failureReason: null },
      ]);
    });

    it('a cancel that finds the order cancelled meanwhile answers 200, releasing stock once (TH7)', async () => {
      const order = await place('card');
      const held = gate();
      const locked = gate();
      // The expiry job, holding the order's payment lock, cancels it first.
      const expiring = database.db.transaction(async (tx) => {
        await app.get(PaymentsService).lockOrderPayments(order.id, tx);
        await app
          .get(OrdersService)
          .applyEvent(order.id, { type: 'reservation_expired', actor: 'system' }, null, tx);
        await app.get(InventoryService).release(order.id, tx);
        locked.open();
        await held.opened;
      });
      await locked.opened;

      const cancelling = act('cancel', order.id, { orderToken: order.accessToken ?? '' });
      await waitForLockWaiters(database.db, 1);
      held.open();
      await expiring;
      const response = await cancelling;

      expect(response.statusCode).toBe(200);
      expect(orderSchema.parse(response.json()).status).toBe('cancelled');
      expect(await stock(order.variantId)).toBe(0);
    });
  });

  describe('switch to COD', () => {
    it('turns an unpaid card order into a confirmed COD order, keeping its stock', async () => {
      const order = await place('card', { phone: '+380671111111' });
      const open = await attempt(order.id);

      const response = await act('switch-to-cod', order.id, {
        orderToken: order.accessToken ?? '',
      });

      expect(response.statusCode).toBe(200);
      const body = orderSchema.parse(response.json());
      expect(body).toMatchObject({ status: 'confirmed', paymentMethod: 'cod', paymentDueAt: null });
      expect(await stock(order.variantId)).toBe(1);
      const rows = await paymentsOf(order.id);
      expect(rows).toHaveLength(2);
      expect(rows).toEqual(
        expect.arrayContaining([
          { method: 'card', status: 'failed', failureReason: 'switched_to_cod' },
          { method: 'cod', status: 'created', failureReason: null },
        ]),
      );
      // The customer's request made no provider call; the queued job removes the invoice (#228).
      expect(removed).toEqual([]);
      expect(await app.get(PaymentsService).removeRetiredInvoice(open.id)).toBe('removed');
      expect(removed).toEqual([open.providerRef]);
    });

    it('switching again answers the order and adds no second COD payment', async () => {
      const order = await place('card', { phone: '+380672222222' });
      await act('switch-to-cod', order.id, { orderToken: order.accessToken ?? '' });

      const again = await act('switch-to-cod', order.id, { orderToken: order.accessToken ?? '' });

      expect(again.statusCode).toBe(200);
      const cod = await database.db
        .select()
        .from(payments)
        .where(and(eq(payments.orderId, order.id), eq(payments.method, 'cod')));
      expect(cod).toHaveLength(1);
    });

    it('refuses a cancelled order, and while a payment is being processed', async () => {
      const cancelled = await place('card', { phone: '+380673333333' });
      await act('cancel', cancelled.id, { orderToken: cancelled.accessToken ?? '' });
      const paying = await place('card', { phone: '+380673333334' });
      await attempt(paying.id, 'processing');

      const late = await act('switch-to-cod', cancelled.id, {
        orderToken: cancelled.accessToken ?? '',
      });
      const busy = await act('switch-to-cod', paying.id, { orderToken: paying.accessToken ?? '' });

      expect([late.statusCode, code(late)]).toEqual([409, 'order_not_switchable']);
      expect([busy.statusCode, code(busy)]).toEqual([409, 'payment_in_progress']);
    });

    it('refuses an order to a parcel locker, as checkout does (#425 N7)', async () => {
      const toLocker = await place('card', { phone: '+380675555555' });
      await sendTo(toLocker.id, 'locker');
      await attempt(toLocker.id);
      const toBranch = await place('card', { phone: '+380675555556' });
      await sendTo(toBranch.id, 'branch');

      const refused = await act('switch-to-cod', toLocker.id, {
        orderToken: toLocker.accessToken ?? '',
      });
      const switched = await act('switch-to-cod', toBranch.id, {
        orderToken: toBranch.accessToken ?? '',
      });

      expect([refused.statusCode, code(refused)]).toEqual([409, 'cod_not_available_at_locker']);
      expect(switched.statusCode).toBe(200);
      // The card order is as it was: still waiting, its payment page still open.
      const [row] = await database.db
        .select({ status: orders.status, paymentMethod: orders.paymentMethod })
        .from(orders)
        .where(eq(orders.id, toLocker.id));
      expect(row).toEqual({ status: 'pending_payment', paymentMethod: 'card' });
      expect(await paymentsOf(toLocker.id)).toEqual([
        { method: 'card', status: 'created', failureReason: null },
      ]);
    });

    it('goes by the phone staff are changing it to at that moment (#581)', async () => {
      const full = '+380674444441';
      await place('cod', { phone: full });
      await place('cod', { phone: full });
      const order = await place('card', { phone: '+380674444442' });
      const held = gate();
      const locked = gate();
      const staff = database.db.transaction(async (tx) => {
        await tx.update(orders).set({ customerPhone: full }).where(eq(orders.id, order.id));
        locked.open();
        await held.opened;
      });
      await locked.opened;

      const switching = act('switch-to-cod', order.id, { orderToken: order.accessToken ?? '' });
      await waitForLockWaiters(database.db, 1);
      held.open();
      await staff;
      const response = await switching;

      expect([response.statusCode, code(response)]).toEqual([409, 'cod_limit']);
    });

    it('keeps to the COD limit per phone, as checkout does', async () => {
      const phone = '+380674444444';
      await place('cod', { phone });
      await place('cod', { phone });
      const order = await place('card', { phone });

      const response = await act('switch-to-cod', order.id, {
        orderToken: order.accessToken ?? '',
      });

      expect([response.statusCode, code(response)]).toEqual([409, 'cod_limit']);
      const [row] = await database.db
        .select({ status: orders.status })
        .from(orders)
        .where(eq(orders.id, order.id));
      expect(row?.status).toBe('pending_payment');
    });
  });

  describe('who may act', () => {
    it.each(['cancel', 'switch-to-cod'] as const)(
      '%s: only the order’s customer or its token holder; anyone else gets 404',
      async (action) => {
        const owner = await customer();
        const stranger = await customer();
        const mine = await place('card', { userId: owner.id, phone: '+380675555555' });
        const guest = await place('card', { phone: '+380675555556' });
        const other = await place('card', { phone: '+380675555557' });

        for (const caller of [
          {},
          { session: stranger.session },
          { orderToken: other.accessToken ?? '' },
          { orderToken: 'not-a-token' },
        ]) {
          expect((await act(action, mine.id, caller)).statusCode).toBe(404);
          expect((await act(action, guest.id, caller)).statusCode).toBe(404);
        }
        expect((await act(action, mine.id, { session: owner.session })).statusCode).toBe(200);
        expect(
          (await act(action, guest.id, { orderToken: guest.accessToken ?? '' })).statusCode,
        ).toBe(200);
      },
    );

    it.each(['cancel', 'switch-to-cod'] as const)(
      '%s: staff sessions are not the customer either (404, nothing changes)',
      async (action) => {
        const owner = await customer();
        const mine = await place('card', { userId: owner.id, phone: '+380675555558' });
        const guest = await place('card', { phone: '+380675555559' });

        for (const role of ['staff', 'admin'] as const) {
          const { session } = await customer(role);
          for (const order of [mine, guest]) {
            const refused = await act(action, order.id, { session });
            expect(refused.statusCode, `${role} ${order.id}`).toBe(404);
            expect(code(refused)).toBe('not_found');
          }
        }
        for (const order of [mine, guest]) {
          const [row] = await database.db
            .select({ status: orders.status, paymentMethod: orders.paymentMethod })
            .from(orders)
            .where(eq(orders.id, order.id));
          expect(row).toEqual({ status: 'pending_payment', paymentMethod: 'card' });
          expect(await stock(order.variantId)).toBe(1);
          expect(await paymentsOf(order.id)).toEqual([]);
        }
      },
    );
  });
});
