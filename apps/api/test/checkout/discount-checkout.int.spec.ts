import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  adminCategorySchema,
  adminDiscountCodeListSchema,
  adminDiscountCodeSchema,
  adminOrderSchema,
  adminProductSchema,
  cartSchema,
  discountCheckSchema,
  placedOrderSchema,
  problemDetailsSchema,
  sessionSchema,
} from '@shop/contracts';
import type { AdminProduct } from '@shop/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { discountCodes, discountRedemptions } from '../../src/checkout/checkout.schema.js';
import { DiscountsService } from '../../src/checkout/discounts.service.js';
import { ReleaseDiscountJob } from '../../src/checkout/release-discount.job.js';
import { parseConfig } from '../../src/config/config.js';
import { orders } from '../../src/orders/orders.schema.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { UNUSED_CARD_PAYMENTS, UNUSED_STORAGE } from '../support/config.js';
import { addPickupPoint } from '../support/pickup-points.js';
import type { TestPickupPoint } from '../support/pickup-points.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { pastSecondFactor } from '../support/second-factor.js';

const PASSWORD = 'correct horse battery staple';
const PRICE = 10_000;

describe('discount codes at checkout (real Postgres)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let staff: string;
  let categoryId: string;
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
      name: { uk: 'Знижки', en: 'Discounts' },
      slug: `discount-tests-${randomUUID().slice(0, 8)}`,
      parentId: null,
    });
    categoryId = adminCategorySchema.parse(category.json()).id;
    branch = await addPickupPoint(database.db);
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
      emailVerifiedAt: new Date(),
    });
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email, password: PASSWORD },
    });
    return await pastSecondFactor(database.db, sessionSchema.parse(login.json()).token);
  }

  function admin(
    method: 'POST' | 'PUT' | 'GET' | 'PATCH' | 'DELETE',
    url: string,
    payload?: object,
  ) {
    const headers = { authorization: `Bearer ${staff}` };
    return payload === undefined
      ? app.inject({ method, url, headers })
      : app.inject({ method, url, headers, payload });
  }

  /** A guest's cart token, or a signed-in customer's session. */
  type Buyer = string | { readonly session: string };
  const headersOf = (buyer: Buyer) =>
    typeof buyer === 'string'
      ? { 'x-cart-token': buyer }
      : { authorization: `Bearer ${buyer.session}` };

  /** A new product at `price` with stock; its variant. */
  async function product(price: number): Promise<string> {
    const created = adminProductSchema.parse(
      (
        await admin('POST', '/admin/products', {
          categoryId,
          name: { uk: unique('Товар'), en: unique('Product') },
          status: 'active',
          variants: [
            { sku: unique('SKU'), price: { amount: price, currency: 'UAH' }, attributes: {} },
          ],
        })
      ).json(),
    ) satisfies AdminProduct;
    const variantId = created.variants[0]?.id ?? '';
    await admin('PUT', `/admin/variants/${variantId}/stock`, {
      available: 50,
      expectedOnHand: 0,
      expectedReserved: 0,
      reason: 'received',
    });
    return variantId;
  }

  /** A signed-in customer's cart holding one product. */
  async function fillCart(customer: { session: string }): Promise<void> {
    const added = await app.inject({
      method: 'POST',
      url: '/store/cart/items',
      headers: headersOf(customer),
      payload: { variantId: await product(PRICE), quantity: 1 },
    });
    expect(added.statusCode).toBe(200);
  }

  /** A guest cart holding one product at `price` (×`quantity`). */
  async function cartWith(price = PRICE, quantity = 1): Promise<string> {
    const variantId = await product(price);
    const added = await app.inject({
      method: 'POST',
      url: '/store/cart/items',
      payload: { variantId, quantity },
    });
    const token = cartSchema.parse(added.json()).cartToken;
    if (token === undefined) throw new Error('No cart token');
    return token;
  }

  async function code(body: Record<string, unknown> = {}): Promise<string> {
    const text = unique('SALE').toUpperCase();
    const response = await admin('POST', '/admin/discount-codes', {
      code: text,
      value: { kind: 'percent', percent: 10 },
      ...body,
    });
    expect(response.statusCode).toBe(201);
    return text;
  }

  function check(cart: Buyer, body: Record<string, unknown>) {
    return app.inject({
      method: 'POST',
      url: '/store/discount-codes/check',
      headers: headersOf(cart),
      payload: body,
    });
  }

  let phone = 2_700_000;
  /** A guest checkout; a phone and email of its own unless given. */
  function checkout(
    cart: Buyer,
    options: {
      discountCode?: string;
      expectedTotal: number;
      email?: string;
      phone?: string;
      paymentMethod?: 'card' | 'cod';
      key?: string;
      pickupPointId?: string;
    },
  ) {
    phone += 1;
    return app.inject({
      method: 'POST',
      url: '/store/checkout',
      headers: { ...headersOf(cart), 'idempotency-key': options.key ?? randomUUID() },
      payload: {
        paymentMethod: options.paymentMethod ?? 'card',
        customer: {
          lastName: 'Коваль',
          firstName: 'Олена',
          email: options.email ?? `${unique('buyer')}@example.com`,
          phone: options.phone ?? `+38050${String(phone)}`,
        },
        locale: 'uk',
        delivery: { pickupPointId: options.pickupPointId ?? branch.id },
        ...(options.discountCode !== undefined && { discountCode: options.discountCode }),
        expectedTotal: { amount: options.expectedTotal, currency: 'UAH' },
      },
    });
  }

  const problemCode = (response: { json: () => unknown }) =>
    problemDetailsSchema.parse(response.json()).code;

  async function codeRow(text: string) {
    const [row] = await database.db
      .select()
      .from(discountCodes)
      .where(eq(discountCodes.code, text));
    return row;
  }

  describe('POST /store/discount-codes/check', () => {
    it('shows what a code takes off the cart, in any case', async () => {
      const text = await code();
      const cart = await cartWith(PRICE, 2);

      const response = await check(cart, { code: text.toLowerCase() });

      expect(response.statusCode).toBe(200);
      expect(discountCheckSchema.parse(response.json())).toEqual({
        code: text,
        subtotal: { amount: 20_000, currency: 'UAH' },
        discount: { amount: 2_000, currency: 'UAH' },
        total: { amount: 18_000, currency: 'UAH' },
      });
    });

    it.each([
      ['an unknown code', null, 'discount_code_invalid'],
      ['an inactive code', { active: false }, 'discount_code_invalid'],
      [
        'an expired code',
        { startsAt: '2020-01-01T00:00:00Z', endsAt: '2020-02-01T00:00:00Z' },
        'discount_code_expired',
      ],
      ['a cart below the minimum', { minOrderAmount: 50_000 }, 'discount_code_minimum'],
    ])('refuses %s with 409', async (_case, body, expected) => {
      const text = body === null ? 'NO-SUCH-CODE' : await code(body);
      const response = await check(await cartWith(), { code: text });
      expect(response.statusCode).toBe(409);
      expect(problemCode(response)).toBe(expected);
      if (expected === 'discount_code_minimum') {
        expect(problemDetailsSchema.parse(response.json())).toMatchObject({
          minOrder: { amount: 50_000, currency: 'UAH' },
        });
      }
    });

    it('answers a code that has not started exactly like an unknown one (#423 M16)', async () => {
      const early = await code({ startsAt: '2099-01-01T00:00:00Z', minOrderAmount: 50_000 });
      const cart = await cartWith();
      const answer = async (text: string) => {
        const { status, title, detail, code } = problemDetailsSchema.parse(
          (await check(cart, { code: text })).json(),
        );
        return { status, title, detail, code };
      };
      expect(await answer(early)).toEqual(await answer('NO-SUCH-CODE'));
      const order = await checkout(cart, { discountCode: early, expectedTotal: 9_000 });
      expect(problemCode(order)).toBe('discount_code_invalid');
    });

    it('takes no contacts: nobody can ask whether someone else used a code (#423 M2)', async () => {
      const text = await code();
      const email = `${unique('private')}@example.com`;
      const phone = '+380503333333';
      const used = { discountCode: text, expectedTotal: 9_000, email, phone };
      expect((await checkout(await cartWith(), used)).statusCode).toBe(201);

      const cart = await cartWith();
      expect((await check(cart, { code: text, email })).statusCode).toBe(400);
      expect((await check(cart, { code: text, phone })).statusCode).toBe(400);
      expect((await check(cart, { code: text })).statusCode).toBe(200);
    });

    it('tells a signed-in customer about their own earlier use only', async () => {
      const text = await code();
      const customer = { session: await signIn('customer') };
      await fillCart(customer);
      expect((await check(customer, { code: text })).statusCode).toBe(200);
      const placed = await checkout(customer, { discountCode: text, expectedTotal: 9_000 });
      expect(placed.statusCode).toBe(201);

      await fillCart(customer);
      expect(problemCode(await check(customer, { code: text }))).toBe('discount_code_already_used');
      const other = { session: await signIn('customer') };
      await fillCart(other);
      expect((await check(other, { code: text })).statusCode).toBe(200);
    });

    it('refuses a code that would take nothing off with 409 discount_code_not_applicable', async () => {
      const text = await code({ value: { kind: 'fixed', amount: 500 } });
      // An order of 1 UAH cannot get cheaper: it must still cost 1 UAH.
      const response = await check(await cartWith(100), { code: text });
      expect(response.statusCode).toBe(409);
      expect(problemCode(response)).toBe('discount_code_not_applicable');
    });

    it('answers 400 for an empty cart and for a malformed code', async () => {
      const text = await code();
      const empty = await app.inject({
        method: 'POST',
        url: '/store/discount-codes/check',
        payload: { code: text },
      });
      expect(empty.statusCode).toBe(400);
      expect(problemCode(empty)).toBe('cart_empty');
      expect((await check(await cartWith(), { code: 'no spaces' })).statusCode).toBe(400);
    });
  });

  describe('checkout with a code', () => {
    it('takes the discount off the order, records the use and shows the code to staff', async () => {
      const text = await code({ value: { kind: 'fixed', amount: 2_500 } });
      const cart = await cartWith(PRICE, 3);

      const response = await checkout(cart, { discountCode: text, expectedTotal: 27_500 });

      expect(response.statusCode).toBe(201);
      const placed = placedOrderSchema.parse(response.json());
      expect(placed.total).toEqual({ amount: 27_500, currency: 'UAH' });
      const [order] = await database.db.select().from(orders).where(eq(orders.id, placed.orderId));
      expect(order).toMatchObject({
        subtotalAmount: 30_000,
        discountAmount: 2_500,
        totalAmount: 27_500,
      });
      const [redemption] = await database.db
        .select()
        .from(discountRedemptions)
        .where(eq(discountRedemptions.orderId, placed.orderId));
      expect(redemption).toMatchObject({ amount: 2_500, status: 'active', userId: null });
      expect((await codeRow(text))?.redemptionCount).toBe(1);
      const staffView = adminOrderSchema.parse(
        (await admin('GET', `/admin/orders/${placed.orderId}`)).json(),
      );
      expect(staffView.discountCode).toBe(text);
    });

    it('refuses a total shown without the discount with 409 price_changed', async () => {
      const text = await code();
      const cart = await cartWith();

      const response = await checkout(cart, { discountCode: text, expectedTotal: PRICE });

      expect(response.statusCode).toBe(409);
      expect(problemCode(response)).toBe('price_changed');
      expect((await codeRow(text))?.redemptionCount).toBe(0);
    });

    it('takes a code from exactly its minimum order on (TW2 of #484)', async () => {
      const text = await code({ minOrderAmount: PRICE });
      const order = { discountCode: text, expectedTotal: 9_000 };
      expect((await checkout(await cartWith(PRICE), order)).statusCode).toBe(201);

      const below = await checkout(await cartWith(PRICE - 100), { ...order, expectedTotal: 8_910 });
      expect(below.statusCode).toBe(409);
      expect(problemCode(below)).toBe('discount_code_minimum');
    });

    it('takes a repeat with another code for another order, not for the first one (TW1 of #484)', async () => {
      const text = await code();
      const cart = await cartWith();
      const repeat = {
        key: randomUUID(),
        email: `${unique('repeat')}@example.com`,
        phone: '+380505555555',
      };
      expect((await checkout(cart, { ...repeat, expectedTotal: PRICE })).statusCode).toBe(201);

      // Answered with the first order, the customer would think the code was applied.
      const withCode = await checkout(cart, {
        ...repeat,
        discountCode: text,
        expectedTotal: 9_000,
      });
      expect(withCode.statusCode).toBe(422);
      expect(problemCode(withCode)).toBe('idempotency_key_reused');
      expect((await checkout(cart, { ...repeat, expectedTotal: PRICE })).statusCode).toBe(201);
    });

    it('counts what the customer pays, not the prices, for the locker limit (TW3 of #484)', async () => {
      const locker = await addPickupPoint(database.db, { kind: 'locker', number: '48999' });
      const text = await code();
      const order = { pickupPointId: locker.id };

      const full = await checkout(await cartWith(3_000_000), {
        ...order,
        expectedTotal: 3_000_000,
      });
      expect(full.statusCode).toBe(400);
      expect(problemCode(full)).toBe('order_too_valuable_for_locker');
      const reduced = { ...order, discountCode: text, expectedTotal: 2_700_000 };
      expect((await checkout(await cartWith(3_000_000), reduced)).statusCode).toBe(201);
    });

    it('caps a fixed amount so the order still costs 1 UAH', async () => {
      const text = await code({ value: { kind: 'fixed', amount: 1_000_000 } });
      const response = await checkout(await cartWith(), { discountCode: text, expectedTotal: 100 });
      expect(response.statusCode).toBe(201);
      expect(placedOrderSchema.parse(response.json()).total.amount).toBe(100);
    });

    it('lets each customer use a code once: the same phone or email counts', async () => {
      const text = await code();
      const email = `${unique('once')}@example.com`;
      const samePhone = '+380502222222';
      expect(
        (
          await checkout(await cartWith(), {
            discountCode: text,
            expectedTotal: 9_000,
            email,
            phone: samePhone,
          })
        ).statusCode,
      ).toBe(201);

      const byEmail = await checkout(await cartWith(), {
        discountCode: text,
        expectedTotal: 9_000,
        email,
      });
      expect(byEmail.statusCode).toBe(409);
      expect(problemCode(byEmail)).toBe('discount_code_already_used');
      const byPhone = await checkout(await cartWith(), {
        discountCode: text,
        expectedTotal: 9_000,
        phone: samePhone,
      });
      expect(problemCode(byPhone)).toBe('discount_code_already_used');
      // Someone else may.
      expect(
        (await checkout(await cartWith(), { discountCode: text, expectedTotal: 9_000 })).statusCode,
      ).toBe(201);
    });

    it('counts an earlier use by account, whatever contacts the order names', async () => {
      const text = await code();
      const customer = { session: await signIn('customer') };
      const order = { discountCode: text, expectedTotal: 9_000 };
      await fillCart(customer);
      expect((await checkout(customer, order)).statusCode).toBe(201);
      await fillCart(customer);
      expect(problemCode(await checkout(customer, order))).toBe('discount_code_already_used');
    });

    it('does not tell an earlier use to an order that would be refused anyway (#423 M2)', async () => {
      const text = await code();
      const phone = '+380504444444';
      const order = { discountCode: text, expectedTotal: 9_000, phone };
      expect((await checkout(await cartWith(), order)).statusCode).toBe(201);

      // A wrong total: the same answer, whether this phone used the code or not.
      const cart = await cartWith();
      const wrong = { discountCode: text, expectedTotal: 1 };
      const known = await checkout(cart, { ...wrong, phone });
      const stranger = await checkout(cart, wrong);
      const strip = (response: { json: () => unknown }) => ({
        ...problemDetailsSchema.parse(response.json()),
        requestId: undefined,
      });
      expect(problemCode(known)).toBe('price_changed');
      expect(strip(known)).toEqual(strip(stranger));

      // The right total, refused for the phone's cash-on-delivery orders.
      const cod = { paymentMethod: 'cod' as const, expectedTotal: PRICE, phone };
      for (let count = 0; count < 2; count += 1) {
        expect((await checkout(await cartWith(), cod)).statusCode).toBe(201);
      }
      const limited = await checkout(cart, { ...order, paymentMethod: 'cod' });
      expect(problemCode(limited)).toBe('cod_limit');
      // Only an order that would be placed learns of it.
      expect(problemCode(await checkout(cart, order))).toBe('discount_code_already_used');
    });

    it('lets one customer use a code once when two of their orders race', async () => {
      const text = await code();
      const carts = await Promise.all([cartWith(), cartWith()]);
      const order = { discountCode: text, expectedTotal: 9_000, phone: '+380505555555' };

      const results = await Promise.all(carts.map((cart) => checkout(cart, order)));

      expect(results.map((response) => response.statusCode).sort()).toEqual([201, 409]);
      const refused = results.find((response) => response.statusCode === 409);
      expect(refused === undefined ? undefined : problemCode(refused)).toBe(
        'discount_code_already_used',
      );
      expect((await codeRow(text))?.redemptionCount).toBe(1);
    });

    it('stops at the total limit, even when two checkouts race for the last use', async () => {
      const text = await code({ maxRedemptions: 1 });
      const [first, second] = await Promise.all([cartWith(), cartWith()]);

      const results = await Promise.all([
        checkout(first, { discountCode: text, expectedTotal: 9_000 }),
        checkout(second, { discountCode: text, expectedTotal: 9_000 }),
      ]);

      expect(results.map((response) => response.statusCode).sort()).toEqual([201, 409]);
      const refused = results.find((response) => response.statusCode === 409);
      expect(refused === undefined ? undefined : problemCode(refused)).toBe(
        'discount_code_exhausted',
      );
      expect((await codeRow(text))?.redemptionCount).toBe(1);
    });
  });

  describe('giving a code back (#271, decision 3)', () => {
    it('frees the code of an order cancelled before payment, for the same customer too', async () => {
      const text = await code({ maxRedemptions: 1 });
      const email = `${unique('back')}@example.com`;
      const placed = placedOrderSchema.parse(
        (
          await checkout(await cartWith(), { discountCode: text, expectedTotal: 9_000, email })
        ).json(),
      );
      const cancel = await app.inject({
        method: 'POST',
        url: `/store/orders/${placed.orderId}/cancel`,
        headers: { 'x-order-token': placed.accessToken ?? '' },
      });
      expect(cancel.statusCode).toBe(200);

      const job = new ReleaseDiscountJob(app.get(DiscountsService));
      const event = {
        eventId: randomUUID(),
        type: 'order.cancelled',
        aggregateType: 'order',
        aggregateId: placed.orderId,
        occurredAt: new Date().toISOString(),
        payload: {
          orderId: placed.orderId,
          status: 'cancelled' as const,
          previousStatus: 'pending_payment' as const,
          paymentMethod: 'card' as const,
        },
      };
      await job.handle(event);
      await job.handle(event);

      expect((await codeRow(text))?.redemptionCount).toBe(0);
      const [redemption] = await database.db
        .select()
        .from(discountRedemptions)
        .where(eq(discountRedemptions.orderId, placed.orderId));
      expect(redemption?.status).toBe('released');
      const again = await checkout(await cartWith(), {
        discountCode: text,
        expectedTotal: 9_000,
        email,
      });
      expect(again.statusCode).toBe(201);
    });

    it('gives a code back once when two releases run at the same moment', async () => {
      const text = await code();
      const placed = placedOrderSchema.parse(
        (await checkout(await cartWith(), { discountCode: text, expectedTotal: 9_000 })).json(),
      );
      expect((await codeRow(text))?.redemptionCount).toBe(1);

      const discounts = app.get(DiscountsService);
      const released = await Promise.all([
        discounts.release(placed.orderId),
        discounts.release(placed.orderId),
      ]);

      expect(released.filter(Boolean)).toHaveLength(1);
      expect((await codeRow(text))?.redemptionCount).toBe(0);
    });

    it('keeps a code used once its only use was given back (#423 M8)', async () => {
      const text = await code();
      const unused = await code();
      const placed = placedOrderSchema.parse(
        (await checkout(await cartWith(), { discountCode: text, expectedTotal: 9_000 })).json(),
      );
      expect(await app.get(DiscountsService).release(placed.orderId)).toBe(true);
      const url = `/admin/discount-codes/${(await codeRow(text))?.id ?? ''}`;

      const seen = adminDiscountCodeSchema.parse((await admin('GET', url)).json());
      expect(seen).toMatchObject({ used: true, redemptionCount: 0 });
      const { items } = adminDiscountCodeListSchema.parse(
        (await admin('GET', '/admin/discount-codes')).json(),
      );
      const listed = new Map(items.map((item) => [item.code, item.used]));
      expect([listed.get(text), listed.get(unused)]).toEqual([true, false]);

      const deleted = await admin('DELETE', `${url}?version=1`);
      expect([deleted.statusCode, problemCode(deleted)]).toEqual([409, 'discount_code_used']);
      const value = { kind: 'percent', percent: 50 };
      const revalued = await admin('PATCH', url, { version: 1, value });
      expect([revalued.statusCode, problemCode(revalued)]).toEqual([409, 'discount_code_used']);
      // Everything else still changes, so it can be retired.
      const retired = await admin('PATCH', url, { version: 1, active: false });
      expect(adminDiscountCodeSchema.parse(retired.json())).toMatchObject({
        active: false,
        used: true,
      });
    });
  });
});
