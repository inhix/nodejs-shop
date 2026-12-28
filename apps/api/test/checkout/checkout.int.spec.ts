import { randomUUID } from 'node:crypto';

import { Logger } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  adminCategorySchema,
  adminProductSchema,
  cartSchema,
  MAX_CUSTOMER_NOTE_LENGTH,
  orderListSchema,
  orderSchema,
  placedOrderSchema,
  problemDetailsSchema,
  sessionSchema,
  validationProblemSchema,
  variantStockSchema,
} from '@shop/contracts';
import type { AdminProduct, PaymentMethod } from '@shop/contracts';
import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { parseConfig } from '../../src/config/config.js';
import { carts, cartItems } from '../../src/cart/cart.schema.js';
import { categories, products, productVariants } from '../../src/catalog/catalog.schema.js';
import { shopDay } from '../../src/catalog/sale-price.js';
import { stockLevels } from '../../src/inventory/inventory.schema.js';
import { orderItems, orders } from '../../src/orders/orders.schema.js';
import { OrdersService } from '../../src/orders/orders.service.js';
import { SealedTokenCleanupJob } from '../../src/orders/sealed-token-cleanup.job.js';
import { TokenSealer } from '../../src/platform/sealed-token.js';
import { payments } from '../../src/payments/payments.schema.js';
import { deliveryCities, pickupPoints } from '../../src/shipping/shipping.schema.js';
import { outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { hashSecretToken } from '../../src/platform/secret-token.js';
import { UNUSED_CARD_PAYMENTS, UNUSED_STORAGE } from '../support/config.js';
import { gate, waitForLockWaiters } from '../support/locks.js';
import { addPickupPoint } from '../support/pickup-points.js';
import type { TestPickupPoint } from '../support/pickup-points.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { pastSecondFactor } from '../support/second-factor.js';

const PASSWORD = 'correct horse battery staple';

type Who = { token: string } | { cart: string } | Record<string, never>;

describe('checkout (real Postgres)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let staff: string;
  let categoryId: string;
  /** A branch every checkout goes to unless a test picks another point (#245). */
  let branch: TestPickupPoint;
  let counter = 0;
  const unique = (prefix: string) => `${prefix}-${String((counter += 1))}`;

  beforeAll(async () => {
    database = await createTestDatabase();
    app = await createApp(
      parseConfig({
        ...UNUSED_STORAGE,
        ...UNUSED_CARD_PAYMENTS,
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        DATABASE_URL: database.url,
        REDIS_URL: 'redis://127.0.0.1:1',
      }),
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    staff = await signIn('staff');
    const category = await admin('POST', '/admin/categories', {
      name: { uk: 'Каса', en: 'Checkout' },
      slug: 'checkout-tests',
      parentId: null,
    });
    categoryId = adminCategorySchema.parse(category.json()).id;
    branch = await addPickupPoint(database.db);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await app.close();
    await database.stop();
  });

  async function signIn(role: 'customer' | 'staff'): Promise<string> {
    const email = `${unique(role)}@example.com`;
    await database.db.insert(users).values({
      email,
      passwordHash: await hashPassword(PASSWORD),
      firstName: 'Test',
      lastName: 'User',
      role,
    });
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email, password: PASSWORD },
    });
    return await pastSecondFactor(database.db, sessionSchema.parse(login.json()).token);
  }

  function admin(method: 'POST' | 'PATCH' | 'PUT' | 'GET', url: string, payload?: object) {
    const headers = { authorization: `Bearer ${staff}` };
    return payload === undefined
      ? app.inject({ method, url, headers })
      : app.inject({ method, url, headers, payload });
  }

  /** An active product with one variant: `stock` units at `price` kopiykas. */
  async function product(options: { stock?: number; price?: number } = {}): Promise<AdminProduct> {
    const response = await admin('POST', '/admin/products', {
      categoryId,
      name: { uk: unique('Товар'), en: unique('Product') },
      status: 'active',
      variants: [
        {
          sku: unique('SKU'),
          price: { amount: options.price ?? 10_000, currency: 'UAH' },
          attributes: {},
        },
      ],
    });
    const created = adminProductSchema.parse(response.json());
    await setStock(variantOf(created), options.stock ?? 10);
    return created;
  }

  async function setStock(variantId: string, onHand: number) {
    const { version } = await stockOf(variantId);
    const response = await admin('PUT', `/admin/variants/${variantId}/stock`, {
      available: onHand,
      version,
      reason: 'count',
    });
    expect(response.statusCode).toBe(200);
  }

  async function stockOf(variantId: string) {
    return variantStockSchema.parse(
      (await admin('GET', `/admin/variants/${variantId}/stock`)).json(),
    );
  }

  function variantOf(created: AdminProduct): string {
    const variant = created.variants[0];
    if (variant === undefined) throw new Error('No variant');
    return variant.id;
  }

  function headers(who: Who): Record<string, string> {
    if ('token' in who) return { authorization: `Bearer ${who.token}` };
    if ('cart' in who) return { 'x-cart-token': who.cart };
    return {};
  }

  /** Adds to the cart; returns the guest's cart token when one was created. */
  async function add(who: Who, variantId: string, quantity = 1): Promise<string | undefined> {
    const response = await app.inject({
      method: 'POST',
      url: '/store/cart/items',
      headers: headers(who),
      payload: { variantId, quantity },
    });
    expect(response.statusCode).toBe(200);
    return cartSchema.parse(response.json()).cartToken;
  }

  async function guestWith(variantId: string, quantity = 1): Promise<string> {
    const token = await add({}, variantId, quantity);
    if (token === undefined) throw new Error('No cart token');
    return token;
  }

  /** The cart's subtotal as the storefront would show it; 0 without a cart. */
  async function shownTotal(who: Who): Promise<number> {
    const response = await app.inject({ method: 'GET', url: '/store/cart', headers: headers(who) });
    return response.statusCode === 200 ? cartSchema.parse(response.json()).subtotal.amount : 0;
  }

  async function checkout(
    who: Who,
    options: {
      paymentMethod?: PaymentMethod;
      phone?: string;
      key?: string | null;
      pickupPointId?: string;
      /** The total the customer was shown; by default the cart's current subtotal. */
      expectedTotal?: number;
      customer?: Record<string, string>;
      customerNote?: string;
    } = {},
  ) {
    const key = options.key === undefined ? randomUUID() : options.key;
    const expectedTotal = options.expectedTotal ?? (await shownTotal(who));
    return app.inject({
      method: 'POST',
      url: '/store/checkout',
      headers: { ...headers(who), ...(key === null ? {} : { 'idempotency-key': key }) },
      payload: {
        paymentMethod: options.paymentMethod ?? 'card',
        customer: {
          lastName: 'Коваль',
          firstName: 'Олена',
          email: 'Olena@Example.com',
          phone: options.phone ?? '050 123 45 67',
          ...options.customer,
        },
        // JSON leaves an undefined field out.
        customerNote: options.customerNote,
        locale: 'uk',
        delivery: { pickupPointId: options.pickupPointId ?? branch.id },
        expectedTotal: { amount: expectedTotal, currency: 'UAH' },
      },
    });
  }

  const code = (response: { json: () => unknown }) =>
    problemDetailsSchema.parse(response.json()).code;

  async function cartLines(who: Who) {
    const response = await app.inject({ method: 'GET', url: '/store/cart', headers: headers(who) });
    return cartSchema.parse(response.json()).lines;
  }

  async function ordersCount(): Promise<number> {
    return (await database.db.select({ id: orders.id }).from(orders)).length;
  }

  describe('placing an order', () => {
    it('turns a guest’s cart into a card order: stock reserved, cart emptied, token returned', async () => {
      const variantId = variantOf(await product({ price: 12_500, stock: 5 }));
      const guest = await guestWith(variantId, 2);

      const response = await checkout({ cart: guest });

      expect(response.statusCode).toBe(201);
      const placed = placedOrderSchema.parse(response.json());
      expect(placed).toMatchObject({
        status: 'pending_payment',
        paymentMethod: 'card',
        total: { amount: 25_000, currency: 'UAH' },
      });
      expect(placed.accessToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(await stockOf(variantId)).toMatchObject({ onHand: 5, reserved: 2 });
      expect(await cartLines({ cart: guest })).toEqual([]);
      const page = await app.inject({
        method: 'GET',
        url: `/store/orders/${placed.orderId}`,
        headers: { 'x-order-token': placed.accessToken ?? '' },
      });
      expect(orderSchema.parse(page.json()).items).toMatchObject([
        { variantId, quantity: 2, unitPrice: { amount: 12_500 } },
      ]);
      const [row] = await database.db.select().from(orders).where(eq(orders.id, placed.orderId));
      // The phone as Nova Poshta needs it; the email as the account rules store it.
      expect(row).toMatchObject({
        customerPhone: '+380501234567',
        customerEmail: 'olena@example.com',
      });
      const paymentWindow = (row?.paymentDueAt?.getTime() ?? 0) - Date.now();
      expect(paymentWindow).toBeGreaterThan(29 * 60_000);
      expect(paymentWindow).toBeLessThanOrEqual(30 * 60_000);
      const events = await database.db
        .select({ type: outboxEvents.eventType })
        .from(outboxEvents)
        .where(eq(outboxEvents.aggregateId, placed.orderId))
        .orderBy(outboxEvents.eventType);
      expect(events.map((event) => event.type)).toEqual(['order.placed', 'stock.moved']);
      // A card order's attempts start when the customer pays (#169).
      expect(
        await database.db.select().from(payments).where(eq(payments.orderId, placed.orderId)),
      ).toEqual([]);
    });

    it('turns a customer’s cart into a COD order on their account, with no token', async () => {
      const variantId = variantOf(await product());
      const customer = await signIn('customer');
      await add({ token: customer }, variantId, 1);

      const response = await checkout(
        { token: customer },
        { paymentMethod: 'cod', phone: '+38 (067) 765-43-21' },
      );

      expect(response.statusCode).toBe(201);
      const placed = placedOrderSchema.parse(response.json());
      expect(placed).toMatchObject({ status: 'confirmed', paymentMethod: 'cod' });
      expect(placed.accessToken).toBeUndefined();
      const mine = await app.inject({
        method: 'GET',
        url: `/me/orders/${placed.orderId}`,
        headers: { authorization: `Bearer ${customer}` },
      });
      expect(mine.statusCode).toBe(200);
      const [row] = await database.db.select().from(orders).where(eq(orders.id, placed.orderId));
      expect(row).toMatchObject({ customerPhone: '+380677654321', paymentDueAt: null });
      // Every order has a payment record; a COD one from checkout on (#169).
      expect(
        await database.db.select().from(payments).where(eq(payments.orderId, placed.orderId)),
      ).toMatchObject([
        { method: 'cod', provider: 'nova_poshta', status: 'created', amount: placed.total.amount },
      ]);
    });

    it('prices every line at checkout, not when it was added', async () => {
      const created = await product({ price: 10_000 });
      const variant = created.variants[0];
      if (variant === undefined) throw new Error('No variant');
      const guest = await guestWith(variant.id, 3);
      await admin('PATCH', `/admin/variants/${variant.id}`, {
        version: variant.version,
        price: { amount: 11_000, currency: 'UAH' },
      });

      const placed = placedOrderSchema.parse((await checkout({ cart: guest })).json());

      expect(placed.total.amount).toBe(33_000);
    });

    it('sells at the price of a sale, and refuses the total from before it (#752)', async () => {
      const created = await product({ price: 10_000 });
      const variant = created.variants[0];
      if (variant === undefined) throw new Error('No variant');
      const guest = await guestWith(variant.id, 3);
      const today = shopDay();
      const sale = { price: { amount: 7_000, currency: 'UAH' }, startsOn: today, endsOn: today };
      await admin('PATCH', `/admin/variants/${variant.id}`, { version: variant.version, sale });

      const late = await checkout({ cart: guest }, { expectedTotal: 30_000 });
      expect([late.statusCode, code(late)]).toEqual([409, 'price_changed']);
      const placed = placedOrderSchema.parse((await checkout({ cart: guest })).json());

      expect(placed.total.amount).toBe(21_000);
      const [item] = await database.db
        .select()
        .from(orderItems)
        .where(eq(orderItems.orderId, placed.orderId));
      expect(item?.unitPriceAmount).toBe(7_000);
    });
  });

  describe('rules the review found untested (#182 TH1-TH4, TH7)', () => {
    it('one key from two customers gives each their own order (TH1)', async () => {
      const variantId = variantOf(await product({ stock: 5 }));
      const [alice, bob] = [await signIn('customer'), await signIn('customer')];
      const key = randomUUID();
      await add({ token: alice }, variantId, 1);
      await add({ token: bob }, variantId, 1);

      const first = placedOrderSchema.parse((await checkout({ token: alice }, { key })).json());
      const second = await checkout({ token: bob }, { key });

      expect(second.statusCode).toBe(201);
      expect(placedOrderSchema.parse(second.json()).orderId).not.toBe(first.orderId);
    });

    it.each(['variant', 'product', 'category'] as const)(
      'refuses a %s deleted after it went into the cart (TH2)',
      async (what) => {
        const created = await product({ stock: 5 });
        const variantId = variantOf(created);
        const guest = await guestWith(variantId, 1);
        const now = new Date();
        if (what === 'variant') {
          await database.db
            .update(productVariants)
            .set({ deletedAt: now })
            .where(eq(productVariants.id, variantId));
        } else if (what === 'product') {
          await database.db
            .update(products)
            .set({ deletedAt: now })
            .where(eq(products.id, created.id));
        } else {
          await database.db
            .update(categories)
            .set({ deletedAt: now })
            .where(eq(categories.id, created.categoryId));
        }

        try {
          const response = await checkout({ cart: guest });

          expect(response.statusCode).toBe(409);
          expect(code(response)).toBe('cart_not_ready');
        } finally {
          // The category is shared by every product in this file: bring it back.
          await database.db
            .update(categories)
            .set({ deletedAt: null })
            .where(eq(categories.id, created.categoryId));
        }
      },
    );

    it('counts a phone’s COD orders as on their way while confirmed, fulfilling or shipped (TH3)', async () => {
      const variantId = variantOf(await product({ stock: 5 }));
      const phone = '+380671234570';
      const placed = placedOrderSchema.parse(
        (
          await checkout({ cart: await guestWith(variantId, 1) }, { paymentMethod: 'cod', phone })
        ).json(),
      );
      const orders = app.get(OrdersService);
      const open = () =>
        database.db.transaction((tx) => orders.lockAndCountOpenCodOrders(phone, tx));
      const move = (type: 'fulfilment_started' | 'parcel_accepted' | 'parcel_delivered') =>
        database.db.transaction((tx) =>
          orders.applyEvent(
            placed.orderId,
            { type, actor: type === 'fulfilment_started' ? 'staff' : 'system' },
            null,
            tx,
          ),
        );

      expect(await open()).toBe(1); // confirmed
      await move('fulfilment_started');
      expect(await open()).toBe(1); // fulfilling
      await move('parcel_accepted');
      expect(await open()).toBe(1); // shipped
      await move('parcel_delivered');
      expect(await open()).toBe(0); // delivered: no longer on its way
    });

    it('refuses with insufficient_stock, and no counts, when stock runs out during checkout (TH4)', async () => {
      // Checkout reads 1 available, then waits for the stock row the test holds; meanwhile the
      // last unit goes. Its reservation then finds none: the error raised inside the transaction.
      const variantId = variantOf(await product({ stock: 1 }));
      const guest = await guestWith(variantId, 1);
      const held = gate();
      const locked = gate();
      const holder = database.db.transaction(async (tx) => {
        await tx
          .select()
          .from(stockLevels)
          .where(eq(stockLevels.variantId, variantId))
          .for('update');
        await tx.update(stockLevels).set({ onHand: 0 }).where(eq(stockLevels.variantId, variantId));
        locked.open();
        await held.opened;
      });
      await locked.opened;

      const placing = checkout({ cart: guest });
      await waitForLockWaiters(database.db, 1);
      held.open();
      await holder;
      const response = await placing;

      expect(response.statusCode).toBe(409);
      expect(code(response)).toBe('insufficient_stock');
      const body = response.json<Record<string, unknown>>();
      expect(body.variantIds).toEqual([variantId]);
      // Customers never see stock counts (#80).
      expect(JSON.stringify(body)).not.toMatch(/onHand|available|reserved|"quantity"/);
    });

    it('keeps the SKU, name and price as they were at checkout (TH7)', async () => {
      const created = await product({ stock: 5, price: 12_345 });
      const variantId = variantOf(created);
      const placed = placedOrderSchema.parse(
        (await checkout({ cart: await guestWith(variantId, 2) })).json(),
      );
      await database.db
        .update(productVariants)
        .set({ sku: 'RENAMED-SKU', priceAmount: 99 })
        .where(eq(productVariants.id, variantId));
      await database.db
        .update(products)
        .set({ name: { uk: 'Інша назва' } })
        .where(eq(products.id, created.id));

      const [item] = await database.db
        .select()
        .from(orderItems)
        .where(eq(orderItems.orderId, placed.orderId));
      expect(item).toMatchObject({
        sku: created.variants[0]?.sku,
        unitPriceAmount: 12_345,
        quantity: 2,
        lineTotalAmount: 24_690,
      });
      expect(item?.productName).toEqual(created.name);
    });
  });

  describe('limits (#182 H4, H7)', () => {
    async function cancel(placed: { orderId: string; accessToken?: string | undefined }) {
      return app.inject({
        method: 'POST',
        url: `/store/orders/${placed.orderId}/cancel`,
        headers: { 'x-order-token': placed.accessToken ?? '' },
      });
    }

    it('a guest cart may have 3 card orders waiting for payment, not 4; COD does not count', async () => {
      const variantId = variantOf(await product({ stock: 10 }));
      const guest = await guestWith(variantId, 1);
      const placed = [];
      for (let i = 0; i < 3; i += 1) {
        if (i > 0) await add({ cart: guest }, variantId, 1);
        const response = await checkout({ cart: guest });
        expect(response.statusCode).toBe(201);
        placed.push(placedOrderSchema.parse(response.json()));
      }
      await add({ cart: guest }, variantId, 1);

      const fourth = await checkout({ cart: guest });
      expect(fourth.statusCode).toBe(409);
      expect(code(fourth)).toBe('too_many_unpaid_orders');
      // Cash on delivery holds no card payment window: not limited by this.
      expect(
        (await checkout({ cart: guest }, { paymentMethod: 'cod', phone: '067 111 22 33' }))
          .statusCode,
      ).toBe(201);

      // Cancelling one frees a place.
      await add({ cart: guest }, variantId, 1);
      expect((await cancel(placed[0] ?? { orderId: '' })).statusCode).toBe(200);
      expect((await checkout({ cart: guest })).statusCode).toBe(201);
    });

    it('a customer may have 3 card orders waiting for payment, whatever cart they used', async () => {
      const variantId = variantOf(await product({ stock: 10 }));
      const session = await signIn('customer');
      for (let i = 0; i < 3; i += 1) {
        await add({ token: session }, variantId, 1);
        expect((await checkout({ token: session })).statusCode).toBe(201);
      }
      await add({ token: session }, variantId, 1);

      const fourth = await checkout({ token: session });
      expect(fourth.statusCode).toBe(409);
      expect(code(fourth)).toBe('too_many_unpaid_orders');
    });

    it('refuses a total larger than an order can hold with 400, placing nothing', async () => {
      const variantId = variantOf(await product({ stock: 5, price: 2_147_483_647 }));
      const guest = await guestWith(variantId, 2);
      const before = await ordersCount();

      // Any shown total: the size is refused before totals are compared.
      const response = await checkout({ cart: guest }, { expectedTotal: 1 });

      expect(response.statusCode).toBe(400);
      expect(code(response)).toBe('order_too_large');
      expect(await ordersCount()).toBe(before);
    });

    it('clears the payment deadline once an order is cancelled or paid (#185 J10)', async () => {
      const variantId = variantOf(await product({ stock: 5 }));
      const cancelled = placedOrderSchema.parse(
        (await checkout({ cart: await guestWith(variantId, 1) })).json(),
      );
      const paid = placedOrderSchema.parse(
        (await checkout({ cart: await guestWith(variantId, 1) })).json(),
      );

      await cancel(cancelled);
      await database.db.transaction((tx) =>
        app.get(OrdersService).applyEvent(
          paid.orderId,
          {
            type: 'payment_succeeded',
            actor: 'system',
            amount: paid.total.amount,
            currency: 'UAH',
          },
          null,
          tx,
        ),
      );

      const dueOf = async (id: string) =>
        (
          await database.db
            .select({ due: orders.paymentDueAt })
            .from(orders)
            .where(eq(orders.id, id))
        )[0]?.due;
      expect(await dueOf(cancelled.orderId)).toBeNull();
      expect(await dueOf(paid.orderId)).toBeNull();
    });
  });

  describe('checkouts that overlap (#182 H1-H3, #185 J13)', () => {
    type Tx = Parameters<Parameters<MigratedDatabase['db']['transaction']>[0]>[0];

    /** Holds the guest cart's row lock, as a cart edit in another tab does, until released. */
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

    async function holdCart(cartToken: string, also?: (tx: Tx) => Promise<unknown>) {
      const held = gate();
      const ready = gate();
      const done = database.db.transaction(async (tx) => {
        await tx
          .select({ id: carts.id })
          .from(carts)
          .where(eq(carts.guestTokenHash, hashSecretToken(cartToken)))
          .for('update');
        await also?.(tx);
        ready.open();
        await held.opened;
      });
      await Promise.race([ready.opened, done]);
      return { release: held.open, done };
    }

    it('two tabs with two keys place one order; the other finds the cart emptied (H1)', async () => {
      const variantId = variantOf(await product({ stock: 5 }));
      const guest = await guestWith(variantId, 1);
      const before = await ordersCount();
      const cart = await holdCart(guest);

      const both = [checkout({ cart: guest }), checkout({ cart: guest })];
      await waitForLockWaiters(database.db, 2);
      cart.release();
      await cart.done;
      const responses = await Promise.all(both);

      expect(responses.map((response) => response.statusCode).sort()).toEqual([201, 400]);
      expect(responses.map((response) => response.statusCode === 400 && code(response))).toContain(
        'cart_empty',
      );
      expect(await ordersCount()).toBe(before + 1);
      expect(await stockOf(variantId)).toMatchObject({ reserved: 1 });
    });

    it('a quantity raised while checkout waited is ordered as raised (H1)', async () => {
      const variantId = variantOf(await product({ stock: 5 }));
      const guest = await guestWith(variantId, 1);
      const cart = await holdCart(guest, (tx) =>
        tx.update(cartItems).set({ quantity: 3 }).where(eq(cartItems.variantId, variantId)),
      );

      // The customer was shown the raised total (#245): this test is about the lock.
      const placing = checkout({ cart: guest }, { expectedTotal: 3 * 10_000 });
      await waitForLockWaiters(database.db);
      cart.release();
      await cart.done;
      const response = await placing;

      expect(response.statusCode).toBe(201);
      expect(await stockOf(variantId)).toMatchObject({ reserved: 3 });
      expect(await cartLines({ cart: guest })).toEqual([]);
    });

    it('a quantity raised while checkout waited is refused if the customer saw the old total (#245)', async () => {
      const variantId = variantOf(await product({ stock: 5 }));
      const guest = await guestWith(variantId, 1);
      const cart = await holdCart(guest, (tx) =>
        tx.update(cartItems).set({ quantity: 3 }).where(eq(cartItems.variantId, variantId)),
      );

      const placing = checkout({ cart: guest }, { expectedTotal: 10_000 });
      await waitForLockWaiters(database.db);
      cart.release();
      await cart.done;
      const response = await placing;

      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({
        code: 'price_changed',
        total: { amount: 30_000, currency: 'UAH' },
      });
      expect(await stockOf(variantId)).toMatchObject({ reserved: 0 });
      expect(await cartLines({ cart: guest })).toHaveLength(1);
    });

    it('the same checkout repeated while the first is still placing gets its order and token (H2, H3)', async () => {
      const variantId = variantOf(await product({ stock: 5 }));
      const guest = await guestWith(variantId, 1);
      const key = randomUUID();
      const before = await ordersCount();
      const cart = await holdCart(guest);

      // The first takes the key's lock and waits for the cart; the repeat waits for the key.
      const first = checkout({ cart: guest }, { key });
      await waitForLockWaiters(database.db, 1);
      const repeat = checkout({ cart: guest }, { key });
      await waitForLockWaiters(database.db, 2);
      cart.release();
      await cart.done;
      const responses = await Promise.all([first, repeat]);

      expect(responses.map((response) => response.statusCode)).toEqual([201, 201]);
      const [a, b] = responses.map((response) => placedOrderSchema.parse(response.json()));
      expect(b?.orderId).toBe(a?.orderId);
      expect(b?.accessToken).toBe(a?.accessToken);
      expect(await ordersCount()).toBe(before + 1);
    });

    it('a product taken off sale while checkout waited is not ordered (J13)', async () => {
      const created = await product({ stock: 5 });
      const variantId = variantOf(created);
      const guest = await guestWith(variantId, 1);
      const before = await ordersCount();
      const cart = await holdCart(guest);

      const placing = checkout({ cart: guest });
      await waitForLockWaiters(database.db);
      await database.db
        .update(products)
        .set({ deletedAt: new Date() })
        .where(eq(products.id, created.id));
      cart.release();
      await cart.done;
      const response = await placing;

      expect(response.statusCode).toBe(409);
      expect(code(response)).toBe('cart_not_ready');
      expect(await ordersCount()).toBe(before);
    });

    it('a staff edit of an ordered product waits until the order commits (#198 L15, TL3)', async () => {
      // Checkout is paused after reading the catalog: the test holds the stock row it reserves
      // next. A soft delete of the product must then wait for the order, not slip in before it.
      const created = await product({ stock: 5 });
      const variantId = variantOf(created);
      const guest = await guestWith(variantId, 1);
      const stock = await holdTransaction(async (tx) => {
        await tx
          .select()
          .from(stockLevels)
          .where(eq(stockLevels.variantId, variantId))
          .for('update');
      });

      const placing = checkout({ cart: guest });
      await waitForLockWaiters(database.db, 1);
      let deleted = false;
      const deleting = database.db
        .update(products)
        .set({ deletedAt: new Date() })
        .where(eq(products.id, created.id))
        .then(() => {
          deleted = true;
        });
      await waitForLockWaiters(database.db, 2);
      expect(deleted).toBe(false);
      stock.release();
      await stock.done;
      const response = await placing;
      await deleting;

      expect(response.statusCode).toBe(201);
      expect(deleted).toBe(true);
    });
  });

  describe('repeating a checkout', () => {
    it('returns the first order and the same token for the same key (#182 H3)', async () => {
      const variantId = variantOf(await product({ stock: 5 }));
      const guest = await guestWith(variantId, 1);
      const key = randomUUID();
      const before = await ordersCount();

      const first = placedOrderSchema.parse((await checkout({ cart: guest }, { key })).json());
      const again = await checkout({ cart: guest }, { key });

      expect(again.statusCode).toBe(201);
      const second = placedOrderSchema.parse(again.json());
      expect(second.orderId).toBe(first.orderId);
      expect(second.accessToken).toBe(first.accessToken);
      expect(await ordersCount()).toBe(before + 1);
      expect(await stockOf(variantId)).toMatchObject({ reserved: 1 });
      const open = (token: string | undefined) =>
        app.inject({
          method: 'GET',
          url: `/store/orders/${first.orderId}`,
          headers: { 'x-order-token': token ?? '' },
        });
      expect((await open(first.accessToken)).statusCode).toBe(200);
    });

    it('a repeat after the copy was cleared answers without a token; the first keeps working (#198 L12)', async () => {
      const variantId = variantOf(await product({ stock: 5 }));
      const guest = await guestWith(variantId, 1);
      const key = randomUUID();
      const first = placedOrderSchema.parse((await checkout({ cart: guest }, { key })).json());
      await database.db
        .update(orders)
        .set({ createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000) })
        .where(eq(orders.id, first.orderId));
      vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);

      await new SealedTokenCleanupJob(app.get(OrdersService)).handle();
      const again = await checkout({ cart: guest }, { key });

      expect(again.statusCode).toBe(201);
      const second = placedOrderSchema.parse(again.json());
      expect(second.orderId).toBe(first.orderId);
      expect(second.accessToken).toBeUndefined();
      const open = await app.inject({
        method: 'GET',
        url: `/store/orders/${first.orderId}`,
        headers: { 'x-order-token': first.accessToken ?? '' },
      });
      expect(open.statusCode).toBe(200);
    });

    it('a copy that cannot be opened answers without a token, logs it, never replaces the token (#198 L3)', async () => {
      const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const variantId = variantOf(await product({ stock: 5 }));
      const guest = await guestWith(variantId, 1);
      const key = randomUUID();
      const first = placedOrderSchema.parse((await checkout({ cart: guest }, { key })).json());
      // As if ORDER_TOKEN_KEY was changed without keeping the old one as previous.
      await database.db
        .update(orders)
        .set({ accessTokenSealed: new TokenSealer(Buffer.alloc(32, 5)).seal('x', 'y') })
        .where(eq(orders.id, first.orderId));

      const again = await checkout({ cart: guest }, { key });

      expect(again.statusCode).toBe(201);
      expect(placedOrderSchema.parse(again.json()).accessToken).toBeUndefined();
      expect(error).toHaveBeenCalledWith(
        { orderId: first.orderId },
        'Sealed order token could not be opened',
      );
      const open = await app.inject({
        method: 'GET',
        url: `/store/orders/${first.orderId}`,
        headers: { 'x-order-token': first.accessToken ?? '' },
      });
      expect(open.statusCode).toBe(200);
    });

    it('clears only the copies of orders more than a day old (#198 L12)', async () => {
      vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      const variantId = variantOf(await product({ stock: 5 }));
      const old = placedOrderSchema.parse(
        (await checkout({ cart: await guestWith(variantId, 1) })).json(),
      );
      const recent = placedOrderSchema.parse(
        (await checkout({ cart: await guestWith(variantId, 1) })).json(),
      );
      await database.db
        .update(orders)
        .set({ createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000) })
        .where(eq(orders.id, old.orderId));

      await new SealedTokenCleanupJob(app.get(OrdersService)).handle();

      const sealedOf = async (id: string) =>
        (
          await database.db
            .select({ sealed: orders.accessTokenSealed })
            .from(orders)
            .where(eq(orders.id, id))
        )[0]?.sealed;
      expect(await sealedOf(old.orderId)).toBeNull();
      expect(await sealedOf(recent.orderId)).not.toBeNull();
    });

    it('places one order when the same checkout arrives twice at once', async () => {
      const variantId = variantOf(await product({ stock: 5 }));
      const guest = await guestWith(variantId, 1);
      const key = randomUUID();
      const before = await ordersCount();

      const responses = await Promise.all([
        checkout({ cart: guest }, { key }),
        checkout({ cart: guest }, { key }),
      ]);

      expect(responses.map((response) => response.statusCode)).toEqual([201, 201]);
      const ids = responses.map((response) => placedOrderSchema.parse(response.json()).orderId);
      expect(ids[0]).toBe(ids[1]);
      expect(await ordersCount()).toBe(before + 1);
      expect(await stockOf(variantId)).toMatchObject({ reserved: 1 });
    });

    it('keeps the note, shows it to the customer, and takes another note as another checkout (#705)', async () => {
      const guest = await guestWith(variantOf(await product({ stock: 5 })), 1);
      const key = randomUUID();
      const customerNote = 'Одним шматком, будь ласка.\nДякую!';
      const first = placedOrderSchema.parse(
        (await checkout({ cart: guest }, { key, customerNote: `  ${customerNote} ` })).json(),
      );
      const again = await checkout({ cart: guest }, { key, customerNote });
      const other = await checkout({ cart: guest }, { key, customerNote: 'Двома шматками' });
      const without = await checkout({ cart: guest }, { key });

      expect(placedOrderSchema.parse(again.json()).orderId).toBe(first.orderId);
      expect([other, without].map((one) => [one.statusCode, code(one)])).toEqual([
        [422, 'idempotency_key_reused'],
        [422, 'idempotency_key_reused'],
      ]);
      const seen = await app.inject({
        method: 'GET',
        url: `/store/orders/${first.orderId}`,
        headers: { 'x-order-token': first.accessToken ?? '' },
      });
      expect(orderSchema.parse(seen.json()).customerNote).toBe(customerNote);
    });

    it('refuses a note that is empty, too long or hides characters (#705)', async () => {
      const guest = await guestWith(variantOf(await product()), 1);
      for (const customerNote of ['  ', 'а'.repeat(MAX_CUSTOMER_NOTE_LENGTH + 1), 'a\u202Eb']) {
        expect((await checkout({ cart: guest }, { customerNote })).statusCode).toBe(400);
      }
      expect(await cartLines({ cart: guest })).toHaveLength(1);
    });

    it('refuses the same key with a different request, but not a differently written phone (#182 H8)', async () => {
      const variantId = variantOf(await product({ stock: 5 }));
      const guest = await guestWith(variantId, 1);
      const key = randomUUID();
      const first = placedOrderSchema.parse((await checkout({ cart: guest }, { key })).json());

      const switched = await checkout({ cart: guest }, { key, paymentMethod: 'cod' });
      const samePhone = await checkout({ cart: guest }, { key, phone: '+380501234567' });

      expect(switched.statusCode).toBe(422);
      expect(code(switched)).toBe('idempotency_key_reused');
      expect(samePhone.statusCode).toBe(201);
      expect(placedOrderSchema.parse(samePhone.json()).orderId).toBe(first.orderId);
    });

    it('never lets another caller reach an order through the same key', async () => {
      const variantId = variantOf(await product({ stock: 5 }));
      const alice = await guestWith(variantId, 1);
      const bob = await guestWith(variantId, 1);
      const key = randomUUID();

      const first = placedOrderSchema.parse((await checkout({ cart: alice }, { key })).json());
      const second = placedOrderSchema.parse((await checkout({ cart: bob }, { key })).json());

      expect(second.orderId).not.toBe(first.orderId);
    });

    it('logs a placed order after commit, with IDs only, and nothing for one rolled back (#198 L20)', async () => {
      const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      const variantId = variantOf(await product({ stock: 1 }));
      const placed = placedOrderSchema.parse(
        (await checkout({ cart: await guestWith(variantId, 1) })).json(),
      );
      expect(log).toHaveBeenCalledWith(
        { orderId: placed.orderId, number: placed.number, paymentMethod: 'card' },
        'Order placed',
      );
      const logged = JSON.stringify(log.mock.calls);
      // The whole number: a random order ID can hold "050".
      expect(logged).not.toMatch(/olena|50 ?123 ?45 ?67|Олена/i);
    });

    it('needs an Idempotency-Key', async () => {
      const guest = await guestWith(variantOf(await product()), 1);
      for (const key of [null, 'short', 'has spaces in it']) {
        const response = await checkout({ cart: guest }, { key });
        expect(response.statusCode).toBe(400);
        expect(code(response)).toBe('idempotency_key_required');
      }
    });
  });

  describe('refusing a checkout', () => {
    it('refuses an empty cart, and a guest without one', async () => {
      const customer = await signIn('customer');
      for (const who of [{ token: customer }, {}] as Who[]) {
        const response = await checkout(who);
        expect(response.statusCode).toBe(400);
        expect(code(response)).toBe('cart_empty');
      }
    });

    it('refuses a cart with short or off-sale lines, naming them, and changes nothing', async () => {
      const short = variantOf(await product({ stock: 5 }));
      const gone = await product({ stock: 5 });
      const fine = variantOf(await product({ stock: 5 }));
      const guest = await guestWith(short, 3);
      await add({ cart: guest }, variantOf(gone), 1);
      await add({ cart: guest }, fine, 1);
      await setStock(short, 2);
      await admin('PATCH', `/admin/products/${gone.id}`, {
        version: gone.version,
        status: 'archived',
      });
      const before = await ordersCount();

      const response = await checkout({ cart: guest });

      expect(response.statusCode).toBe(409);
      const body = problemDetailsSchema.parse(response.json());
      expect(body.code).toBe('cart_not_ready');
      expect(new Set(body.variantIds as string[])).toEqual(new Set([short, variantOf(gone)]));
      // Customers never see stock counts (#80).
      expect(body).not.toHaveProperty('available');
      expect(body.detail).not.toMatch(/\d/);
      expect(await ordersCount()).toBe(before);
      expect(await cartLines({ cart: guest })).toHaveLength(3);
    });

    it('refuses a total of zero', async () => {
      const guest = await guestWith(variantOf(await product({ price: 0 })), 1);
      const response = await checkout({ cart: guest });
      expect(response.statusCode).toBe(400);
      expect(code(response)).toBe('zero_total');
    });

    it('refuses a phone that is not Ukrainian, or not a phone', async () => {
      const guest = await guestWith(variantOf(await product()), 1);
      for (const phone of ['+44 20 7946 0958', '12345', 'call me']) {
        const response = await checkout({ cart: guest }, { phone });
        expect(response.statusCode).toBe(400);
        expect(JSON.stringify(response.json())).toContain('invalid_phone');
      }
    });

    it('refuses a landline or toll-free number: Nova Poshta texts the recipient (#232)', async () => {
      const guest = await guestWith(variantOf(await product()), 1);
      const before = await ordersCount();
      for (const phone of ['044 234 56 78', '0800 500 335']) {
        const response = await checkout({ cart: guest }, { phone });
        expect(response.statusCode).toBe(400);
        expect(validationProblemSchema.parse(response.json()).errors).toEqual([
          expect.objectContaining({
            pointer: '/customer/phone',
            code: 'invalid_phone',
            detail: 'A Ukrainian mobile number, e.g. 050 123 45 67.',
          }),
        ]);
      }
      expect(await ordersCount()).toBe(before);
    });

    it('lets only one of two customers take the last unit', async () => {
      const variantId = variantOf(await product({ stock: 1 }));
      const first = await guestWith(variantId, 1);
      const second = await guestWith(variantId, 1);

      const responses = await Promise.all([checkout({ cart: first }), checkout({ cart: second })]);

      expect(responses.map((response) => response.statusCode).sort()).toEqual([201, 409]);
      const loser = responses.find((response) => response.statusCode === 409);
      if (loser === undefined) throw new Error('No refused checkout');
      // Refused either before the transaction (the cart already looked short) or by the
      // reservation itself: both say the stock ran out, never how much is left.
      expect(['insufficient_stock', 'cart_not_ready']).toContain(code(loser));
      expect(await stockOf(variantId)).toMatchObject({ onHand: 1, reserved: 1 });
    });
  });

  describe('cash on delivery', () => {
    const phone = () => `+38050${String(1_000_000 + (counter += 1)).slice(-7)}`;

    it('allows two open COD orders per phone, then refuses; cards and finished orders do not count', async () => {
      const variantId = variantOf(await product({ stock: 50 }));
      const number = phone();
      const cod = async () =>
        checkout({ cart: await guestWith(variantId, 1) }, { paymentMethod: 'cod', phone: number });

      const first = placedOrderSchema.parse((await cod()).json());
      expect((await cod()).statusCode).toBe(201);
      const third = await cod();
      expect(third.statusCode).toBe(409);
      expect(code(third)).toBe('cod_limit');
      // A card order for the same phone is fine.
      expect(
        (await checkout({ cart: await guestWith(variantId, 1) }, { phone: number })).statusCode,
      ).toBe(201);

      // Once one COD order is cancelled, the phone may place another.
      await database.db.transaction((tx) =>
        app
          .get(OrdersService)
          .applyEvent(first.orderId, { type: 'cancel_requested', actor: 'staff' }, null, tx),
      );
      expect((await cod()).statusCode).toBe(201);
    });

    it('holds the limit when two COD checkouts for one phone arrive at once', async () => {
      const variantId = variantOf(await product({ stock: 50 }));
      const number = phone();
      await checkout(
        { cart: await guestWith(variantId, 1) },
        { paymentMethod: 'cod', phone: number },
      );
      const carts = await Promise.all([guestWith(variantId, 1), guestWith(variantId, 1)]);

      const responses = await Promise.all(
        carts.map((cart) => checkout({ cart }, { paymentMethod: 'cod', phone: number })),
      );

      expect(responses.map((response) => response.statusCode).sort()).toEqual([201, 409]);
      const open = await database.db
        .select({ id: orders.id })
        .from(orders)
        .where(and(eq(orders.customerPhone, number), eq(orders.paymentMethod, 'cod')));
      expect(open).toHaveLength(2);
    });
  });
  describe('delivery, names and the shown total (#245)', () => {
    async function orderPage(placed: { orderId: string; accessToken?: string | undefined }) {
      const page = await app.inject({
        method: 'GET',
        url: `/store/orders/${placed.orderId}`,
        headers: { 'x-order-token': placed.accessToken ?? '' },
      });
      return orderSchema.parse(page.json());
    }

    it('stores the names in Ukrainian letters and the pickup point as it was', async () => {
      const variantId = variantOf(await product({ stock: 5 }));
      const response = await checkout(
        { cart: await guestWith(variantId) },
        {
          customer: {
            lastName: ' Кам’янська-Іваненко ',
            firstName: 'Ольга   Марія',
            paternalName: 'Петрівна',
          },
        },
      );

      expect(response.statusCode).toBe(201);
      const placed = placedOrderSchema.parse(response.json());
      const [row] = await database.db.select().from(orders).where(eq(orders.id, placed.orderId));
      expect(row).toMatchObject({
        customerLastName: "Кам'янська-Іваненко",
        customerFirstName: 'Ольга Марія',
        customerPaternalName: 'Петрівна',
        pickupPointId: branch.id,
      });
      const delivery = {
        carrier: 'nova_poshta',
        kind: 'branch',
        number: '1',
        name: 'Відділення №1: вул. Пирогівський шлях, 135',
        shortAddress: 'Київ, вул. Пирогівський шлях, 135',
        city: 'Київ',
        region: 'Київська',
      };
      expect(row?.deliverySnapshot).toEqual(delivery);
      expect((await orderPage(placed)).delivery).toEqual(delivery);
    });

    it('keeps the snapshot when the point is renamed or closed later', async () => {
      const point = await addPickupPoint(database.db, { number: '77' });
      const variantId = variantOf(await product({ stock: 5 }));
      const placed = placedOrderSchema.parse(
        (await checkout({ cart: await guestWith(variantId) }, { pickupPointId: point.id })).json(),
      );
      await database.db
        .update(pickupPoints)
        .set({ name: 'Перейменовано', isActive: false })
        .where(eq(pickupPoints.id, point.id));

      expect((await orderPage(placed)).delivery).toMatchObject({
        number: '77',
        name: 'Відділення №77: вул. Пирогівський шлях, 135',
      });
    });

    it('needs no paternal name', async () => {
      const variantId = variantOf(await product({ stock: 5 }));
      const placed = placedOrderSchema.parse(
        (await checkout({ cart: await guestWith(variantId) })).json(),
      );
      const [row] = await database.db.select().from(orders).where(eq(orders.id, placed.orderId));
      expect(row?.customerPaternalName).toBeNull();
    });

    it.each([
      ['Latin letters', { lastName: 'Kovalenko' }, '/customer/lastName'],
      ['Russian-only letters', { firstName: 'Эдуард' }, '/customer/firstName'],
      ['ё', { lastName: 'Сёмина' }, '/customer/lastName'],
      ['digits', { paternalName: 'Петрович2' }, '/customer/paternalName'],
      ['a leading hyphen', { lastName: '-Коваль' }, '/customer/lastName'],
      ['two apostrophes in a row', { lastName: "Кам''янська" }, '/customer/lastName'],
    ])('refuses a name with %s: cyrillic_required', async (_case, customer, pointer) => {
      const variantId = variantOf(await product({ stock: 5 }));
      const before = await ordersCount();

      const response = await checkout({ cart: await guestWith(variantId) }, { customer });

      expect(response.statusCode).toBe(400);
      expect(validationProblemSchema.parse(response.json()).errors).toEqual([
        expect.objectContaining({ in: 'body', pointer, code: 'cyrillic_required' }),
      ]);
      expect(await ordersCount()).toBe(before);
    });

    it('names every bad field at once, the phone included', async () => {
      const variantId = variantOf(await product({ stock: 5 }));
      const response = await checkout(
        { cart: await guestWith(variantId) },
        { phone: '044 123 45 67', customer: { lastName: 'Smith', firstName: 'John' } },
      );
      expect(
        validationProblemSchema
          .parse(response.json())
          .errors.map((error) => [error.pointer, error.code]),
      ).toEqual([
        ['/customer/phone', 'invalid_phone'],
        ['/customer/lastName', 'cyrillic_required'],
        ['/customer/firstName', 'cyrillic_required'],
      ]);
    });

    it('refuses an unknown or closed pickup point with 409, placing nothing', async () => {
      const closed = await addPickupPoint(database.db, { active: false });
      for (const pickupPointId of [randomUUID(), closed.id]) {
        const variantId = variantOf(await product({ stock: 5 }));
        const guest = await guestWith(variantId);
        const before = await ordersCount();

        const response = await checkout({ cart: guest }, { pickupPointId });

        expect(response.statusCode).toBe(409);
        expect(code(response)).toBe('pickup_point_unavailable');
        expect(await ordersCount()).toBe(before);
        expect(await cartLines({ cart: guest })).toHaveLength(1);
      }
    });

    it('refuses a point whose city is no longer active', async () => {
      const point = await addPickupPoint(database.db, { number: '9' });
      await database.db
        .update(deliveryCities)
        .set({ isActive: false })
        .where(eq(deliveryCities.id, point.cityId));
      const variantId = variantOf(await product({ stock: 5 }));

      const response = await checkout(
        { cart: await guestWith(variantId) },
        { pickupPointId: point.id },
      );

      expect(response.statusCode).toBe(409);
      expect(code(response)).toBe('pickup_point_unavailable');
    });

    it('sends cash on delivery to branches only; a card order may go to a locker', async () => {
      const locker = await addPickupPoint(database.db, { kind: 'locker', number: '48446' });
      const variantId = variantOf(await product({ stock: 5 }));

      const cod = await checkout(
        { cart: await guestWith(variantId) },
        { paymentMethod: 'cod', pickupPointId: locker.id, phone: '067 765 43 21' },
      );
      expect(cod.statusCode).toBe(400);
      expect(code(cod)).toBe('cod_not_available_at_locker');

      const card = await checkout(
        { cart: await guestWith(variantId) },
        { paymentMethod: 'card', pickupPointId: locker.id },
      );
      expect(card.statusCode).toBe(201);
    });

    it('refuses a locker for an order above 29,000 UAH (#249)', async () => {
      const locker = await addPickupPoint(database.db, { kind: 'locker', number: '48447' });
      const variantId = variantOf(await product({ stock: 5, price: 2_900_100 }));

      const tooMuch = await checkout(
        { cart: await guestWith(variantId) },
        { pickupPointId: locker.id },
      );

      expect(tooMuch.statusCode).toBe(400);
      expect(code(tooMuch)).toBe('order_too_valuable_for_locker');
      const atLimit = variantOf(await product({ stock: 5, price: 2_900_000 }));
      const fine = await checkout({ cart: await guestWith(atLimit) }, { pickupPointId: locker.id });
      expect(fine.statusCode).toBe(201);
    });

    it('refuses with 409 price_changed when the price changed after it was shown', async () => {
      const created = await product({ stock: 5, price: 10_000 });
      const variantId = variantOf(created);
      const guest = await guestWith(variantId, 2);
      const shown = await shownTotal({ cart: guest });
      await database.db
        .update(productVariants)
        .set({ priceAmount: 12_000 })
        .where(eq(productVariants.id, variantId));
      const before = await ordersCount();

      const response = await checkout({ cart: guest }, { expectedTotal: shown });

      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({
        code: 'price_changed',
        total: { amount: 24_000, currency: 'UAH' },
      });
      expect(await ordersCount()).toBe(before);
      expect(await stockOf(variantId)).toMatchObject({ reserved: 0 });
      // Confirming the new total places the order at the current price.
      const confirmed = await checkout({ cart: guest }, { expectedTotal: 24_000 });
      expect(confirmed.statusCode).toBe(201);
      expect(placedOrderSchema.parse(confirmed.json()).total.amount).toBe(24_000);
    });

    it('never prices from the shown total: a lower one is refused, not charged', async () => {
      const variantId = variantOf(await product({ stock: 5, price: 10_000 }));
      const response = await checkout({ cart: await guestWith(variantId) }, { expectedTotal: 1 });
      expect(response.statusCode).toBe(409);
      expect(code(response)).toBe('price_changed');
    });

    it('treats a repeat with another pickup point as another checkout, but not another shown total', async () => {
      const other = await addPickupPoint(database.db, { number: '5' });
      const variantId = variantOf(await product({ stock: 5 }));
      const guest = await guestWith(variantId);
      const key = randomUUID();
      const first = await checkout({ cart: guest }, { key });
      expect(first.statusCode).toBe(201);

      const otherPoint = await checkout({ cart: guest }, { key, pickupPointId: other.id });
      expect(otherPoint.statusCode).toBe(422);
      expect(code(otherPoint)).toBe('idempotency_key_reused');

      const otherTotal = await checkout({ cart: guest }, { key, expectedTotal: 999 });
      expect(otherTotal.statusCode).toBe(201);
      expect(placedOrderSchema.parse(otherTotal.json()).orderId).toBe(
        placedOrderSchema.parse(first.json()).orderId,
      );
    });

    it('treats apostrophe styles and spaces in a repeat as the same names', async () => {
      const variantId = variantOf(await product({ stock: 5 }));
      const guest = await guestWith(variantId);
      const key = randomUUID();
      const first = await checkout({ cart: guest }, { key, customer: { lastName: "Кам'янська" } });
      const repeat = await checkout(
        { cart: guest },
        { key, customer: { lastName: ' Кам’янська ' } },
      );
      expect(repeat.statusCode).toBe(201);
      expect(placedOrderSchema.parse(repeat.json()).orderId).toBe(
        placedOrderSchema.parse(first.json()).orderId,
      );
    });
  });

  describe('guest orders for verified customers (#269)', () => {
    /** A customer account with `email`, signed in; verified unless told otherwise. */
    async function customerWith(email: string, verified: boolean): Promise<string> {
      await database.db.insert(users).values({
        email,
        passwordHash: await hashPassword(PASSWORD),
        firstName: 'Олена',
        lastName: 'Коваль',
        role: 'customer',
        emailVerifiedAt: verified ? new Date() : null,
      });
      const login = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email, password: PASSWORD },
      });
      return await pastSecondFactor(database.db, sessionSchema.parse(login.json()).token);
    }

    /** A guest order placed with `email`. */
    let nextPhone = 2_690_000;

    async function guestOrder(email: string, paymentMethod: PaymentMethod = 'cod') {
      const variantId = variantOf(await product());
      const guest = await guestWith(variantId, 1);
      // A phone of its own: the open-COD limit counts per phone (#182 H5).
      nextPhone += 1;
      const response = await checkout(
        { cart: guest },
        { paymentMethod, customer: { email }, phone: `+38050${String(nextPhone)}` },
      );
      expect(response.statusCode).toBe(201);
      return placedOrderSchema.parse(response.json());
    }

    function asCustomer(token: string, method: 'GET' | 'POST', url: string) {
      return app.inject({ method, url, headers: { authorization: `Bearer ${token}` } });
    }

    it('shows a verified customer their guest orders by email, and nobody else’s', async () => {
      const email = `${unique('guest')}@example.com`;
      const mine = await guestOrder(email);
      const someoneElses = await guestOrder(`${unique('other')}@example.com`);
      const customer = await customerWith(email, true);

      const list = await asCustomer(customer, 'GET', '/me/orders');
      expect(list.statusCode).toBe(200);
      const ids = orderListSchema.parse(list.json()).items.map((item) => item.id);
      expect(ids).toContain(mine.orderId);
      expect(ids).not.toContain(someoneElses.orderId);

      expect((await asCustomer(customer, 'GET', `/me/orders/${mine.orderId}`)).statusCode).toBe(
        200,
      );
      expect(
        (await asCustomer(customer, 'GET', `/me/orders/${someoneElses.orderId}`)).statusCode,
      ).toBe(404);

      // Nothing about the order changed: the guest link still works.
      const [row] = await database.db.select().from(orders).where(eq(orders.id, mine.orderId));
      expect(row?.userId).toBeNull();
      const guestView = await app.inject({
        method: 'GET',
        url: `/store/orders/${mine.orderId}`,
        headers: { 'x-order-token': mine.accessToken ?? '' },
      });
      expect(guestView.statusCode).toBe(200);
    });

    it('shows nothing by email alone: an unverified customer does not see them', async () => {
      const email = `${unique('guest')}@example.com`;
      const order = await guestOrder(email);
      const customer = await customerWith(email, false);

      const list = orderListSchema.parse((await asCustomer(customer, 'GET', '/me/orders')).json());
      expect(list.items.map((item) => item.id)).not.toContain(order.orderId);
      expect((await asCustomer(customer, 'GET', `/me/orders/${order.orderId}`)).statusCode).toBe(
        404,
      );
      const cancel = await asCustomer(customer, 'POST', `/store/orders/${order.orderId}/cancel`);
      expect(cancel.statusCode).toBe(404);
    });

    it('lets a verified customer act on such an order as its guest link would: cancel it', async () => {
      const email = `${unique('guest')}@example.com`;
      const order = await guestOrder(email);
      const customer = await customerWith(email, true);

      const cancel = await asCustomer(customer, 'POST', `/store/orders/${order.orderId}/cancel`);

      expect(cancel.statusCode).toBe(200);
      const [row] = await database.db.select().from(orders).where(eq(orders.id, order.orderId));
      expect(row?.status).toBe('cancelled');
    });

    it('never shows another account’s order, even one placed with the same email', async () => {
      const email = `${unique('guest')}@example.com`;
      const other = await customerWith(`${unique('other')}@example.com`, true);
      const variantId = variantOf(await product());
      await add({ token: other }, variantId, 1);
      nextPhone += 1;
      const placed = await checkout(
        { token: other },
        { paymentMethod: 'cod', customer: { email }, phone: `+38050${String(nextPhone)}` },
      );
      expect(placed.statusCode).toBe(201);
      const theirs = placedOrderSchema.parse(placed.json());
      const customer = await customerWith(email, true);

      const ids = orderListSchema
        .parse((await asCustomer(customer, 'GET', '/me/orders')).json())
        .items.map((item) => item.id);

      expect(ids).not.toContain(theirs.orderId);
      expect((await asCustomer(customer, 'GET', `/me/orders/${theirs.orderId}`)).statusCode).toBe(
        404,
      );
    });

    it('includes guest orders placed after the account, without a sign-in', async () => {
      const email = `${unique('guest')}@example.com`;
      const customer = await customerWith(email, true);
      const later = await guestOrder(email, 'card');

      const ids = orderListSchema
        .parse((await asCustomer(customer, 'GET', '/me/orders')).json())
        .items.map((item) => item.id);

      expect(ids).toContain(later.orderId);
      // The guest who placed it still has their token: checking out as a guest keeps working.
      expect(later.accessToken).toBeDefined();
    });
  });

  describe('fabric sold by length (ADR 0032)', () => {
    async function fabric(stock = 2000): Promise<AdminProduct> {
      const response = await admin('POST', '/admin/products', {
        categoryId,
        name: { uk: unique('Льон'), en: unique('Linen') },
        status: 'active',
        variants: [
          {
            measure: 'length',
            sku: unique('FAB'),
            pricePerMetre: { amount: 24_550, currency: 'UAH' },
          },
        ],
      });
      const created = adminProductSchema.parse(response.json());
      await setStock(variantOf(created), stock);
      return created;
    }

    it('orders 1.3 m beside two pieces: snapshot, totals, stock and the item count', async () => {
      const cloth = variantOf(await fabric());
      const shirt = variantOf(await product({ price: 10_000 }));
      const customer = await signIn('customer');
      await add({ token: customer }, cloth, 13);
      await add({ token: customer }, shirt, 2);

      const response = await checkout(
        { token: customer },
        { paymentMethod: 'cod', phone: '+38 (067) 765-11-22' },
      );
      expect(response.statusCode).toBe(201);
      const placed = placedOrderSchema.parse(response.json());
      expect(placed.total.amount).toBe(31_915 + 20_000);

      const headers = { authorization: `Bearer ${customer}` };
      const page = orderSchema.parse(
        (await app.inject({ method: 'GET', url: `/me/orders/${placed.orderId}`, headers })).json(),
      );
      expect(
        page.items.map((item) => [
          item.measure,
          item.quantity,
          item.unitPrice.amount,
          item.pricePerMetre?.amount ?? null,
          item.lineTotal.amount,
        ]),
      ).toEqual([
        ['length', 13, 2455, 24_550, 31_915],
        ['piece', 2, 10_000, null, 20_000],
      ]);
      expect((await stockOf(cloth)).reserved).toBe(13);
      const list = orderListSchema.parse(
        (await app.inject({ method: 'GET', url: '/me/orders', headers })).json(),
      );
      // Two pieces, plus one fabric line.
      expect(list.items.find((item) => item.id === placed.orderId)?.itemCount).toBe(3);
    });

    it('refuses a cart whose fabric line no longer fits its minimum, placing nothing', async () => {
      const cloth = variantOf(await fabric());
      const guest = await guestWith(cloth, 6);
      expect(
        (await admin('PATCH', `/admin/variants/${cloth}`, { version: 1, minQuantity: 10 }))
          .statusCode,
      ).toBe(200);
      const before = await ordersCount();

      const response = await checkout({ cart: guest }, { expectedTotal: 2455 * 6 });

      expect(response.statusCode).toBe(409);
      expect(code(response)).toBe('cart_not_ready');
      expect(await ordersCount()).toBe(before);
    });
  });

  describe('fabric samples (ADR 0034)', () => {
    /** A fabric with `colours` variants and 25 ₴ samples; a 10 cm minimum unless given. */
    async function fabric(options: { colours?: number; stock?: number; min?: number } = {}) {
      const response = await admin('POST', '/admin/products', {
        categoryId,
        name: { uk: unique('Льон'), en: unique('Linen') },
        status: 'active',
        samplePrice: { amount: 2_500, currency: 'UAH' },
        variants: Array.from({ length: options.colours ?? 1 }, (_, index) => ({
          measure: 'length',
          sku: unique('SMP'),
          pricePerMetre: { amount: 24_550, currency: 'UAH' },
          minQuantity: options.min ?? 1,
          attributes: { color: `колір ${String(index)}` },
        })),
      });
      const created = adminProductSchema.parse(response.json());
      for (const variant of created.variants) await setStock(variant.id, options.stock ?? 100);
      return created;
    }

    /** Adds a sample; returns the guest's cart token when one was created. */
    async function addSample(who: Who, variantId: string): Promise<string> {
      const response = await app.inject({
        method: 'POST',
        url: '/store/cart/samples',
        headers: headers(who),
        payload: { variantId },
      });
      expect(response.statusCode).toBe(200);
      return cartSchema.parse(response.json()).cartToken ?? '';
    }

    async function orderOf(response: { json: () => unknown }) {
      const placed = placedOrderSchema.parse(response.json());
      const page = await app.inject({
        method: 'GET',
        url: `/store/orders/${placed.orderId}`,
        headers: { 'x-order-token': placed.accessToken ?? '' },
      });
      return orderSchema.parse(page.json());
    }

    it('orders a sample alone by card: its own price, no stock held, cart emptied', async () => {
      const variantId = variantOf(await fabric());
      const guest = await addSample({}, variantId);

      const response = await checkout({ cart: guest });

      expect(response.statusCode).toBe(201);
      const order = await orderOf(response);
      expect(order.items).toMatchObject([
        {
          kind: 'sample',
          variantId,
          quantity: 1,
          measure: 'piece',
          unitPrice: { amount: 2_500 },
          pricePerMetre: null,
          lineTotal: { amount: 2_500 },
        },
      ]);
      expect(order.total.amount).toBe(2_500);
      expect((await stockOf(variantId)).reserved).toBe(0);
      expect(await cartLines({ cart: guest })).toEqual([]);

      // Nothing was reserved, so there is nothing to release: cancelling still works.
      const { accessToken = '' } = placedOrderSchema.parse(response.json());
      const cancelled = await app.inject({
        method: 'POST',
        url: `/store/orders/${order.id}/cancel`,
        headers: { 'x-order-token': accessToken },
      });
      expect(orderSchema.parse(cancelled.json()).status).toBe('cancelled');
    });

    it('orders a sample beside a length of the same colour, holding only the length, also by COD', async () => {
      const variantId = variantOf(await fabric());
      const guest = await guestWith(variantId, 13);
      await addSample({ cart: guest }, variantId);

      const response = await checkout(
        { cart: guest },
        { paymentMethod: 'cod', phone: '+380671112233' },
      );

      expect(response.statusCode).toBe(201);
      const order = await orderOf(response);
      expect(order.items.map((item) => [item.kind, item.quantity, item.lineTotal.amount])).toEqual([
        ['product', 13, 31_915],
        ['sample', 1, 2_500],
      ]);
      expect((await stockOf(variantId)).reserved).toBe(13);
      expect(await cartLines({ cart: guest })).toEqual([]);
    });

    it('refuses samples alone by COD, at checkout and when switching, but still takes the card', async () => {
      const guest = await addSample({}, variantOf(await fabric()));
      const before = await ordersCount();

      const cod = await checkout({ cart: guest }, { paymentMethod: 'cod' });
      expect(cod.statusCode).toBe(400);
      expect(code(cod)).toBe('cod_not_available_for_samples');
      expect(await ordersCount()).toBe(before);

      const placed = placedOrderSchema.parse((await checkout({ cart: guest })).json());
      const switched = await app.inject({
        method: 'POST',
        url: `/store/orders/${placed.orderId}/switch-to-cod`,
        headers: { 'x-order-token': placed.accessToken ?? '' },
      });
      expect(switched.statusCode).toBe(409);
      expect(code(switched)).toBe('cod_not_available_for_samples');
      const [row] = await database.db.select().from(orders).where(eq(orders.id, placed.orderId));
      expect(row).toMatchObject({ status: 'pending_payment', paymentMethod: 'card' });
    });

    it('lets a card order of fabric and a sample switch to COD', async () => {
      const variantId = variantOf(await fabric());
      const guest = await guestWith(variantId, 5);
      await addSample({ cart: guest }, variantId);
      const placed = placedOrderSchema.parse(
        (await checkout({ cart: guest }, { phone: '+380671112244' })).json(),
      );
      const switched = await app.inject({
        method: 'POST',
        url: `/store/orders/${placed.orderId}/switch-to-cod`,
        headers: { 'x-order-token': placed.accessToken ?? '' },
      });
      expect(orderSchema.parse(switched.json()).status).toBe('confirmed');
    });

    it('refuses a sample whose colour ran out or whose samples ended, placing nothing', async () => {
      const soldOut = variantOf(await fabric({ min: 5 }));
      const ended = await fabric();
      const guests = [await addSample({}, soldOut), await addSample({}, variantOf(ended))];
      await setStock(soldOut, 4);
      await admin('PATCH', `/admin/products/${ended.id}`, { version: 1, samplePrice: null });
      const before = await ordersCount();

      for (const [index, variantId] of [soldOut, variantOf(ended)].entries()) {
        const response = await checkout({ cart: guests[index] ?? '' }, { expectedTotal: 2_500 });
        expect(response.statusCode).toBe(409);
        expect(problemDetailsSchema.parse(response.json())).toMatchObject({
          code: 'cart_not_ready',
          variantIds: [variantId],
        });
      }
      expect(await ordersCount()).toBe(before);
    });

    it('refuses more than 10 samples, as only a merge can leave, until some are removed', async () => {
      const colours = (await fabric({ colours: 11 })).variants.map((variant) => variant.id);
      const token = await signIn('customer');
      for (const variantId of colours.slice(0, 10)) await addSample({ token }, variantId);
      const guest = await addSample({}, colours[10] ?? '');
      const merged = await app.inject({
        method: 'POST',
        url: '/me/cart/merge',
        headers: { authorization: `Bearer ${token}`, 'x-cart-token': guest },
      });
      expect(cartSchema.parse(merged.json()).lines).toHaveLength(11);

      const over = await checkout({ token });
      expect(over.statusCode).toBe(409);
      expect(code(over)).toBe('too_many_samples');

      await app.inject({
        method: 'DELETE',
        url: `/store/cart/samples/${colours[0] ?? ''}`,
        headers: headers({ token }),
      });
      expect((await checkout({ token })).statusCode).toBe(201);
    });
  });
});
