import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  adminCategorySchema,
  adminProductSchema,
  cartSchema,
  checkoutOptionsSchema,
  placedOrderSchema,
  problemDetailsSchema,
  sessionSchema,
} from '@shop/contracts';
import type { PaymentMethod } from '@shop/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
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

describe('checkout options and card payments switched off (#310, real Postgres)', () => {
  let database: MigratedDatabase;
  /** Both providers, listed in the opposite order to the contract's enum. */
  let bothProviders: NestFastifyApplication;
  /** LiqPay only. */
  let liqpayOnly: NestFastifyApplication;
  /** No card provider: cash on delivery only. */
  let cardsOff: NestFastifyApplication;
  let staffToken: string;
  let categoryId: string;
  let branch: TestPickupPoint;
  let counter = 0;
  const unique = (prefix: string) => `${prefix}-${String((counter += 1))}`;
  let nextPhone = 3_200_000;
  const phone = () => `+38050${String((nextPhone += 1))}`;

  async function start(settings: Record<string, string>): Promise<NestFastifyApplication> {
    const app = await createApp(
      parseConfig({
        ...UNUSED_STORAGE,
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        DATABASE_URL: database.url,
        REDIS_URL: 'redis://127.0.0.1:1',
        ...settings,
      }),
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    return app;
  }

  beforeAll(async () => {
    database = await createTestDatabase();
    bothProviders = await start({
      ...UNUSED_CARD_PAYMENTS,
      CARD_PAYMENT_PROVIDERS: 'liqpay,monobank',
      MONOBANK_TOKEN: 'unused',
      // Its key warm-up at startup fails at once against a closed port, and is only logged.
      MONOBANK_API_URL: 'http://127.0.0.1:1',
    });
    liqpayOnly = await start(UNUSED_CARD_PAYMENTS);
    cardsOff = await start({});

    const email = `${unique('staff')}@example.com`;
    await database.db.insert(users).values({
      email,
      passwordHash: await hashPassword(PASSWORD),
      firstName: 'Test',
      lastName: 'Staff',
      role: 'staff',
      emailVerifiedAt: new Date(),
    });
    const login = await cardsOff.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email, password: PASSWORD },
    });
    staffToken = await pastSecondFactor(database.db, sessionSchema.parse(login.json()).token);
    const category = await asStaff('POST', '/admin/categories', {
      name: { uk: 'Опції', en: 'Options' },
      slug: `checkout-options-${randomUUID().slice(0, 8)}`,
      parentId: null,
    });
    categoryId = adminCategorySchema.parse(category.json()).id;
    branch = await addPickupPoint(database.db);
  });

  afterAll(async () => {
    await Promise.all([bothProviders.close(), liqpayOnly.close(), cardsOff.close()]);
    await database.stop();
  });

  function asStaff(method: 'POST' | 'PUT', url: string, payload: object) {
    return cardsOff.inject({
      method,
      url,
      headers: { authorization: `Bearer ${staffToken}` },
      payload,
    });
  }

  function options(app: NestFastifyApplication) {
    return app.inject({ method: 'GET', url: '/store/checkout/options' });
  }

  /** A guest cart holding the only unit of a new product; its `X-Cart-Token` header. */
  async function guestCartWithLastUnit(): Promise<Record<string, string>> {
    const product = adminProductSchema.parse(
      (
        await asStaff('POST', '/admin/products', {
          categoryId,
          name: { uk: unique('Товар'), en: unique('Product') },
          status: 'active',
          variants: [
            { sku: unique('SKU'), price: { amount: 10_000, currency: 'UAH' }, attributes: {} },
          ],
        })
      ).json(),
    );
    const variantId = product.variants[0]?.id ?? '';
    await asStaff('PUT', `/admin/variants/${variantId}/stock`, {
      available: 1,
      expectedOnHand: 0,
      expectedReserved: 0,
      reason: 'received',
    });
    const added = await cardsOff.inject({
      method: 'POST',
      url: '/store/cart/items',
      payload: { variantId, quantity: 1 },
    });
    return { 'x-cart-token': cartSchema.parse(added.json()).cartToken ?? '' };
  }

  function checkout(
    app: NestFastifyApplication,
    cart: Record<string, string>,
    paymentMethod: PaymentMethod,
    email: string,
  ) {
    return app.inject({
      method: 'POST',
      url: '/store/checkout',
      headers: { ...cart, 'idempotency-key': randomUUID() },
      payload: {
        paymentMethod,
        customer: { lastName: 'Коваль', firstName: 'Олена', email, phone: phone() },
        locale: 'uk',
        delivery: { pickupPointId: branch.id },
        expectedTotal: { amount: 10_000, currency: 'UAH' },
      },
    });
  }

  async function ordersOf(email: string) {
    return database.db.select().from(orders).where(eq(orders.customerEmail, email));
  }

  describe('GET /store/checkout/options', () => {
    it('lists the providers switched on, in the configured order, to anyone', async () => {
      const response = await options(bothProviders);

      expect(response.statusCode).toBe(200);
      expect(checkoutOptionsSchema.parse(response.json())).toEqual({
        cardProviders: ['liqpay', 'monobank'],
        cashOnDelivery: true,
      });
      expect(checkoutOptionsSchema.parse((await options(liqpayOnly)).json())).toEqual({
        cardProviders: ['liqpay'],
        cashOnDelivery: true,
      });
    });

    it('lists no card provider while card payments are off; cash on delivery stays', async () => {
      const response = await options(cardsOff);

      expect(response.statusCode).toBe(200);
      expect(checkoutOptionsSchema.parse(response.json())).toEqual({
        cardProviders: [],
        cashOnDelivery: true,
      });
    });
  });

  describe('card checkout while card payments are off', () => {
    it('refuses with 409 and holds nothing: the cart stays, and its last unit can still be bought', async () => {
      const cart = await guestCartWithLastUnit();
      const email = `${unique('buyer')}@example.com`;

      const refused = await checkout(cardsOff, cart, 'card', email);

      expect(refused.statusCode).toBe(409);
      expect(problemDetailsSchema.parse(refused.json()).code).toBe('card_payments_unavailable');
      expect(await ordersOf(email)).toEqual([]);
      const kept = await cardsOff.inject({ method: 'GET', url: '/store/cart', headers: cart });
      expect(cartSchema.parse(kept.json()).lines).toHaveLength(1);
      // The only unit was not reserved: cash on delivery takes it.
      const cod = await checkout(cardsOff, cart, 'cod', email);
      expect(cod.statusCode).toBe(201);
      expect(placedOrderSchema.parse(cod.json())).toMatchObject({
        paymentMethod: 'cod',
        status: 'confirmed',
      });
    });

    it('places the card order once a provider is switched on', async () => {
      const cart = await guestCartWithLastUnit();
      const email = `${unique('buyer')}@example.com`;

      const placed = await checkout(liqpayOnly, cart, 'card', email);

      expect(placed.statusCode).toBe(201);
      expect(placedOrderSchema.parse(placed.json())).toMatchObject({
        paymentMethod: 'card',
        status: 'pending_payment',
      });
    });
  });
});
