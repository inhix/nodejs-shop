import { randomBytes } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { orderListSchema, orderSchema, sessionSchema } from '@shop/contracts';
import type { PaymentMethod } from '@shop/contracts';
import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { categories, products, productVariants } from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { orderItems, orders, orderStatusHistory } from '../../src/orders/orders.schema.js';
import { OrdersService } from '../../src/orders/orders.service.js';
import type { NewOrder, PlacedOrder } from '../../src/orders/orders.service.js';
import {
  SEALED_TOKEN_CLEANUP_BATCH,
  SealedTokenCleanupJob,
} from '../../src/orders/sealed-token-cleanup.job.js';
import { outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { whileRowsLocked } from '../support/locks.js';
import { pgError, createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

const PASSWORD = 'correct horse battery staple';

describe('orders service and order pages (real Postgres)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let service: OrdersService;
  let variantId: string;
  let otherVariantId: string;
  let counter = 0;
  const unique = (prefix: string) => `${prefix}-${String((counter += 1))}`;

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
    await app.getHttpAdapter().getInstance().ready();
    service = app.get(OrdersService);
    variantId = await variant();
    otherVariantId = await variant();
  });

  afterAll(async () => {
    await app.close();
    await database.stop();
  });

  async function variant(): Promise<string> {
    const [category] = await database.db
      .insert(categories)
      .values({ slug: unique('cat'), name: { uk: 'Взуття' } })
      .returning();
    const [product] = await database.db
      .insert(products)
      .values({ categoryId: category?.id ?? '', slug: unique('p'), name: { uk: 'Кросівки' } })
      .returning();
    const [row] = await database.db
      .insert(productVariants)
      .values({ productId: product?.id ?? '', sku: unique('SKU'), priceAmount: 125_000 })
      .returning();
    return row?.id ?? '';
  }

  /** A customer, signed in: their user ID and session token. */
  async function customer(): Promise<{ id: string; token: string }> {
    const email = `${unique('buyer')}@example.com`;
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

  function newOrder(paymentMethod: PaymentMethod, values: Partial<NewOrder> = {}): NewOrder {
    return {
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
          productName: { uk: 'Кросівки', en: 'Sneakers' },
          sku: 'SNK-42',
          attributes: { size: '42' },
          unitPriceAmount: 125_000,
          quantity: 2,
        },
        {
          variantId: otherVariantId,
          productName: { uk: 'Шкарпетки' },
          sku: 'SOCK-1',
          attributes: {},
          unitPriceAmount: 15_000,
          quantity: 1,
        },
      ],
      discountAmount: 5_000,
      shippingAmount: 0,
      paymentDueAt: paymentMethod === 'card' ? new Date(Date.now() + 30 * 60_000) : null,
      ...values,
    };
  }

  const place = (order: NewOrder): Promise<PlacedOrder> =>
    database.db.transaction((tx) => service.placeOrder(order, tx));

  async function eventsFor(orderId: string) {
    return database.db
      .select({ type: outboxEvents.eventType, payload: outboxEvents.payload })
      .from(outboxEvents)
      .where(and(eq(outboxEvents.aggregateType, 'order'), eq(outboxEvents.aggregateId, orderId)))
      .orderBy(outboxEvents.createdAt, outboxEvents.id);
  }

  async function orderRow(orderId: string) {
    const [row] = await database.db.select().from(orders).where(eq(orders.id, orderId));
    return row;
  }

  describe('placing an order', () => {
    it('writes a card order at pending_payment, with items, history and order.placed', async () => {
      const placed = await place(newOrder('card'));

      expect(placed).toMatchObject({ status: 'pending_payment', totalAmount: 260_000 });
      expect(placed.number).toBeGreaterThanOrEqual(100_001);
      const row = await orderRow(placed.id);
      expect(row).toMatchObject({
        subtotalAmount: 265_000,
        discountAmount: 5_000,
        totalAmount: 260_000,
        paymentMethod: 'card',
        userId: null,
      });
      expect(row?.paymentDueAt).toBeInstanceOf(Date);
      const items = await database.db
        .select({ sku: orderItems.sku, lineTotal: orderItems.lineTotalAmount })
        .from(orderItems)
        .where(eq(orderItems.orderId, placed.id));
      expect(items.map((item) => item.lineTotal).sort()).toEqual([15_000, 250_000]);
      const history = await database.db
        .select()
        .from(orderStatusHistory)
        .where(eq(orderStatusHistory.orderId, placed.id));
      expect(history).toMatchObject([
        {
          fromStatus: null,
          toStatus: 'pending_payment',
          event: 'order_placed',
          actorType: 'customer',
        },
      ]);
      expect(await eventsFor(placed.id)).toEqual([
        {
          type: 'order.placed',
          payload: {
            orderId: placed.id,
            status: 'pending_payment',
            previousStatus: null,
            paymentMethod: 'card',
          },
        },
      ]);
    });

    it('gives a guest order a token, stored only as its hash, and a customer’s order none', async () => {
      const guest = await place(newOrder('cod'));
      const buyer = await customer();
      const own = await place(newOrder('cod', { userId: buyer.id }));

      expect(guest.status).toBe('confirmed');
      expect(guest.accessToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect((await orderRow(guest.id))?.accessTokenHash).not.toBe(guest.accessToken);
      expect(own.accessToken).toBeUndefined();
      expect((await orderRow(own.id))?.accessTokenHash).toBeNull();
    });

    it('writes nothing when any part fails', async () => {
      const email = `${unique('atomic')}@example.com`;
      const broken = newOrder('card', {
        customer: {
          email,
          phone: '+380501234567',
          lastName: 'Тест',
          firstName: 'Тест',
          paternalName: null,
        },
        lines: [{ ...newOrder('card').lines[0], variantId, sku: ' ' } as NewOrder['lines'][0]],
      });

      await expect(place(broken)).rejects.toThrow();

      expect(
        await database.db.select().from(orders).where(eq(orders.customerEmail, email)),
      ).toEqual([]);
    });

    it('keeps a sample beside its fabric, and tells them apart on the receipt (ADR 0034)', async () => {
      const fabric = {
        variantId,
        productName: { uk: 'Льон', en: 'Linen' },
        sku: 'FAB-1',
        attributes: { color: 'синій' },
        unitPriceAmount: 2_455,
        quantity: 13,
        measure: 'length',
      } as const;
      const sample = {
        ...fabric,
        kind: 'sample',
        unitPriceAmount: 2_500,
        quantity: 1,
        measure: 'piece',
      } as const;

      const placed = await place(newOrder('card', { lines: [fabric, sample], discountAmount: 0 }));

      expect((await service.receiptContents(placed.id))?.lines).toEqual([
        { name: 'Льон, синій', sku: 'FAB-1', unitPrice: 2_455, quantity: 13, measure: 'length' },
        {
          name: 'Зразок: Льон, синій',
          sku: 'FAB-1/SAMPLE',
          unitPrice: 2_500,
          quantity: 1,
          measure: 'piece',
        },
      ]);
      expect(await service.hasOnlySamples(placed.id)).toBe(false);
      await expect(place(newOrder('card', { lines: [sample, sample] }))).rejects.toThrow(
        'may appear once per order',
      );
    });

    it('is refused by the database for a sample of more than one piece', async () => {
      const placed = await place(newOrder('card'));
      const constraint = await database.db
        .update(orderItems)
        .set({ kind: 'sample', quantity: 2, unitPriceAmount: 1, lineTotalAmount: 2 })
        .where(eq(orderItems.orderId, placed.id))
        .catch((error: unknown) => pgError(error)?.constraint);
      expect(constraint).toBe('order_items_one_sample');
    });

    it('is refused by the database for a guest order without a token, or a customer’s with one', async () => {
      const buyer = await customer();
      const insert = (values: { userId: string | null; accessTokenHash: string | null }) =>
        database.db
          .insert(orders)
          .values({
            status: 'confirmed',
            paymentMethod: 'cod',
            customerEmail: 'olena@example.com',
            customerPhone: '+380501234567',
            customerLastName: 'Коваль',
            customerFirstName: 'Олена',
            subtotalAmount: 1,
            totalAmount: 1,
            ...values,
          })
          .catch((error: unknown) => pgError(error)?.constraint);

      expect(await insert({ userId: null, accessTokenHash: null })).toBe('orders_token_for_guests');
      expect(await insert({ userId: buyer.id, accessTokenHash: 'x' })).toBe(
        'orders_token_for_guests',
      );
    });
  });

  describe('clearing sealed guest tokens (#198 L12, #183 TI6)', () => {
    /** Guest orders placed two days ago that still keep a sealed token copy. */
    async function sealed(count: number): Promise<string[]> {
      const rows = await database.db
        .insert(orders)
        .values(
          Array.from({ length: count }, () => ({
            status: 'confirmed' as const,
            paymentMethod: 'cod' as const,
            customerEmail: 'olena@example.com',
            customerPhone: '+380501234567',
            customerLastName: 'Коваль',
            customerFirstName: 'Олена',
            subtotalAmount: 1,
            totalAmount: 1,
            accessTokenHash: randomBytes(32).toString('base64url'),
            accessTokenSealed: 'sealed',
            createdAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
          })),
        )
        .returning({ id: orders.id });
      return rows.map((row) => row.id);
    }
    const stillSealed = async (ids: readonly string[]) =>
      database.db.$count(
        orders,
        and(inArray(orders.id, [...ids]), isNotNull(orders.accessTokenSealed)),
      );

    it('clears more than one batch', async () => {
      const ids = await sealed(SEALED_TOKEN_CLEANUP_BATCH + 5);

      await new SealedTokenCleanupJob(service).handle();

      expect(await stillSealed(ids)).toBe(0);
    });

    it('skips an order another run holds, instead of waiting for it', async () => {
      const [held, free] = await sealed(2);

      const cleared = await whileRowsLocked(
        database.db,
        (tx) =>
          tx
            .select()
            .from(orders)
            .where(eq(orders.id, held ?? ''))
            .for('update'),
        () => service.clearSealedTokens(new Date(), 10),
      );

      expect(cleared).toBe(1);
      expect(await stillSealed([held ?? ''])).toBe(1);
      expect(await stillSealed([free ?? ''])).toBe(0);
      await service.clearSealedTokens(new Date(), 10);
    });
  });

  describe('changing status', () => {
    const apply = (
      orderId: string,
      event: Parameters<OrdersService['applyEvent']>[1],
      actorId: string | null = null,
    ) => database.db.transaction((tx) => service.applyEvent(orderId, event, actorId, tx));

    it('applies an allowed event: status, history and order.<status>', async () => {
      const placed = await place(newOrder('card'));

      const result = await apply(placed.id, {
        type: 'payment_succeeded',
        actor: 'system',
        amount: 260_000,
        currency: 'UAH',
      });

      expect(result).toEqual({ ok: true, from: 'pending_payment', to: 'paid' });
      expect((await orderRow(placed.id))?.status).toBe('paid');
      expect((await eventsFor(placed.id)).map((event) => event.type)).toEqual([
        'order.placed',
        'order.paid',
      ]);
      expect((await eventsFor(placed.id))[1]?.payload).toEqual({
        orderId: placed.id,
        status: 'paid',
        previousStatus: 'pending_payment',
        paymentMethod: 'card',
      });
    });

    it('returns refusals without changing anything', async () => {
      const placed = await place(newOrder('card'));

      expect(
        await apply(placed.id, {
          type: 'payment_succeeded',
          actor: 'system',
          amount: 1,
          currency: 'UAH',
        }),
      ).toMatchObject({ ok: false, error: { kind: 'guard_failed', reason: 'amount_mismatch' } });
      expect(await apply(placed.id, { type: 'parcel_delivered', actor: 'system' })).toMatchObject({
        ok: false,
        error: { kind: 'not_allowed' },
      });
      expect(
        await apply(placed.id, { type: 'reservation_expired', actor: 'customer' }),
      ).toMatchObject({ ok: false, error: { kind: 'forbidden_actor' } });
      expect(
        await apply('0193b1c0-0000-7000-8000-000000000000', {
          type: 'cancel_requested',
          actor: 'staff',
        }),
      ).toEqual({ ok: false, error: { kind: 'not_found' } });

      expect((await orderRow(placed.id))?.status).toBe('pending_payment');
      expect((await eventsFor(placed.id)).map((event) => event.type)).toEqual(['order.placed']);
    });

    it('turns a card order into a COD order on switched_to_cod', async () => {
      const placed = await place(newOrder('card'));

      const result = await apply(placed.id, { type: 'switched_to_cod', actor: 'customer' });

      expect(result).toEqual({ ok: true, from: 'pending_payment', to: 'confirmed' });
      expect(await orderRow(placed.id)).toMatchObject({
        status: 'confirmed',
        paymentMethod: 'cod',
        paymentDueAt: null,
      });
      expect((await eventsFor(placed.id)).at(-1)).toEqual({
        type: 'order.confirmed',
        payload: {
          orderId: placed.id,
          status: 'confirmed',
          previousStatus: 'pending_payment',
          paymentMethod: 'cod',
        },
      });
    });

    it('lets only one of two concurrent events through', async () => {
      const placed = await place(newOrder('card'));
      // The payment holds its transaction open while the expiry job tries the same order: the
      // job must wait for it, then see the order paid and be refused.
      let commitPayment = (): void => undefined;
      const paymentMayCommit = new Promise<void>((resolve) => {
        commitPayment = resolve;
      });
      let markApplied = (): void => undefined;
      const paymentApplied = new Promise<void>((resolve) => {
        markApplied = resolve;
      });
      const payment = database.db.transaction(async (tx) => {
        const result = await service.applyEvent(
          placed.id,
          { type: 'payment_succeeded', actor: 'system', amount: 260_000, currency: 'UAH' },
          null,
          tx,
        );
        markApplied();
        await paymentMayCommit;
        return result;
      });
      await paymentApplied;
      const expiry = apply(placed.id, { type: 'reservation_expired', actor: 'system' });
      await new Promise((resolve) => setTimeout(resolve, 200)); // `expiry` is now waiting
      commitPayment();

      expect(await payment).toEqual({ ok: true, from: 'pending_payment', to: 'paid' });
      expect(await expiry).toMatchObject({
        ok: false,
        error: { kind: 'not_allowed', status: 'paid' },
      });
      const history = await database.db
        .select()
        .from(orderStatusHistory)
        .where(eq(orderStatusHistory.orderId, placed.id));
      expect(history).toHaveLength(2);
    });
  });

  describe('order pages', () => {
    it('lists a customer’s own orders, newest first, page by page', async () => {
      const buyer = await customer();
      const other = await customer();
      const first = await place(newOrder('cod', { userId: buyer.id }));
      const second = await place(newOrder('card', { userId: buyer.id }));
      await place(newOrder('cod', { userId: other.id }));
      const headers = { authorization: `Bearer ${buyer.token}` };

      const page1 = orderListSchema.parse(
        (await app.inject({ method: 'GET', url: '/me/orders?limit=1', headers })).json(),
      );
      const page2 = orderListSchema.parse(
        (
          await app.inject({
            method: 'GET',
            url: `/me/orders?limit=1&cursor=${page1.nextCursor ?? ''}`,
            headers,
          })
        ).json(),
      );

      expect(page1.items.map((item) => item.id)).toEqual([second.id]);
      expect(page1.items[0]).toMatchObject({ total: { amount: 260_000 }, itemCount: 3 });
      expect(page2.items.map((item) => item.id)).toEqual([first.id]);
      expect(page2.nextCursor).toBeNull();
    });

    it('shows a customer their order, and answers 404 for another customer’s', async () => {
      const buyer = await customer();
      const other = await customer();
      const placed = await place(newOrder('card', { userId: buyer.id }));

      const own = await app.inject({
        method: 'GET',
        url: `/me/orders/${placed.id}?locale=en`,
        headers: { authorization: `Bearer ${buyer.token}` },
      });
      const theirs = await app.inject({
        method: 'GET',
        url: `/me/orders/${placed.id}`,
        headers: { authorization: `Bearer ${other.token}` },
      });

      expect(own.statusCode).toBe(200);
      const order = orderSchema.parse(own.json());
      expect(order).toMatchObject({
        id: placed.id,
        status: 'pending_payment',
        total: { amount: 260_000, currency: 'UAH' },
        timeline: [{ status: 'pending_payment' }],
      });
      // English where the order has it, Ukrainian otherwise.
      expect(order.items.map((item) => item.name).sort()).toEqual(['Sneakers', 'Шкарпетки']);
      expect(theirs.statusCode).toBe(404);
      expect((await app.inject({ method: 'GET', url: '/me/orders' })).statusCode).toBe(401);
    });

    it('opens a guest order only with its own token', async () => {
      const a = await place(newOrder('cod'));
      const b = await place(newOrder('cod'));
      const buyer = await customer();
      const own = await place(newOrder('cod', { userId: buyer.id }));
      const open = (orderId: string, token?: string) =>
        app.inject({
          method: 'GET',
          url: `/store/orders/${orderId}`,
          headers: token === undefined ? {} : { 'x-order-token': token },
        });

      expect((await open(a.id, a.accessToken)).statusCode).toBe(200);
      expect((await open(a.id)).statusCode).toBe(404);
      expect((await open(a.id, b.accessToken)).statusCode).toBe(404);
      expect((await open(a.id, randomBytes(32).toString('base64url'))).statusCode).toBe(404);
      expect((await open(a.id, 'not-a-token')).statusCode).toBe(404);
      // A customer's order has no token: the guest page never opens it.
      expect((await open(own.id, a.accessToken)).statusCode).toBe(404);
    });

    it('shows items as bought, whatever the catalog says now, and the timeline', async () => {
      const placed = await place(newOrder('card'));
      await database.db
        .update(productVariants)
        .set({ priceAmount: 999_999, sku: unique('RENAMED') })
        .where(eq(productVariants.id, variantId));
      await database.db.transaction((tx) =>
        service.applyEvent(placed.id, { type: 'cancel_requested', actor: 'customer' }, null, tx),
      );

      const order = orderSchema.parse(
        (
          await app.inject({
            method: 'GET',
            url: `/store/orders/${placed.id}`,
            headers: { 'x-order-token': placed.accessToken ?? '' },
          })
        ).json(),
      );

      expect(order.items.find((item) => item.variantId === variantId)).toMatchObject({
        sku: 'SNK-42',
        unitPrice: { amount: 125_000 },
        quantity: 2,
        lineTotal: { amount: 250_000 },
      });
      expect(order.timeline.map((step) => step.status)).toEqual(['pending_payment', 'cancelled']);
      // Nothing for staff only: no actor IDs, no contact details.
      expect(JSON.stringify(order)).not.toMatch(/olena@example\.com|actor/);
    });
  });
});
