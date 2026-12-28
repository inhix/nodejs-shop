import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { lastDeliverySchema, sessionSchema } from '@shop/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { categories, products, productVariants } from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { orders } from '../../src/orders/orders.schema.js';
import { OrdersService } from '../../src/orders/orders.service.js';
import { deliveryCities, pickupPoints } from '../../src/shipping/shipping.schema.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { addPickupPoint } from '../support/pickup-points.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

const PASSWORD = 'correct horse battery staple';

describe('the branch of the last order (real Postgres) (#753)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let variantId: string;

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
    const [category] = await database.db
      .insert(categories)
      .values({ slug: 'fabrics', name: { uk: 'Тканини' } })
      .returning();
    const [product] = await database.db
      .insert(products)
      .values({ categoryId: category?.id ?? '', slug: 'linen', name: { uk: 'Льон' } })
      .returning();
    const [variant] = await database.db
      .insert(productVariants)
      .values({ productId: product?.id ?? '', sku: 'LEN', priceAmount: 1_000 })
      .returning();
    variantId = variant?.id ?? '';
  });

  afterAll(async () => {
    await app.close();
    await database.stop();
  });

  async function customer({ verified = false } = {}) {
    const email = `buyer-${randomUUID()}@example.com`;
    const [user] = await database.db
      .insert(users)
      .values({
        email,
        passwordHash: await hashPassword(PASSWORD),
        firstName: 'Олена',
        lastName: 'Коваль',
        role: 'customer',
        ...(verified && { emailVerifiedAt: new Date() }),
      })
      .returning({ id: users.id });
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email, password: PASSWORD },
    });
    return { id: user?.id ?? '', email, session: sessionSchema.parse(login.json()).token };
  }

  /** An order to the point, as checkout stores it; a guest's without a user. */
  async function order(pickupPointId: string, email: string, userId: string | null) {
    const { id } = await database.db.transaction((tx) =>
      app.get(OrdersService).placeOrder(
        {
          userId,
          paymentMethod: 'cod',
          customer: {
            email,
            phone: '+380501234567',
            lastName: 'Коваль',
            firstName: 'Олена',
            paternalName: null,
          },
          delivery: {
            pickupPointId,
            snapshot: {
              carrier: 'nova_poshta',
              kind: 'branch',
              number: '1',
              name: 'Відділення №1',
              shortAddress: 'Київ, вул. Стара, 1',
              city: 'Київ',
              region: 'Київська',
            },
          },
          locale: 'uk',
          lines: [
            {
              variantId,
              productName: { uk: 'Льон' },
              sku: 'LEN',
              attributes: {},
              unitPriceAmount: 1_000,
              quantity: 1,
            },
          ],
          discountAmount: 0,
          shippingAmount: 0,
          paymentDueAt: null,
        },
        tx,
      ),
    );
    return id;
  }

  async function last(session: string) {
    const response = await app.inject({
      method: 'GET',
      url: '/me/last-delivery',
      headers: { authorization: `Bearer ${session}` },
    });
    expect(response.statusCode, response.body).toBe(200);
    return lastDeliverySchema.parse(response.json()).last;
  }

  it("is the newest order's, also when that order was cancelled", async () => {
    const buyer = await customer();
    expect(await last(buyer.session)).toBeNull();
    const first = await addPickupPoint(database.db);
    const locker = await addPickupPoint(database.db, { kind: 'locker', number: '20001' });
    await order(first.id, buyer.email, buyer.id);
    const newest = await order(locker.id, buyer.email, buyer.id);
    await database.db.update(orders).set({ status: 'cancelled' }).where(eq(orders.id, newest));

    expect(await last(buyer.session)).toMatchObject({
      city: { id: locker.cityId, name: 'Київ', region: 'Київська' },
      point: { id: locker.id, kind: 'locker', number: '20001' },
    });
  });

  it('is nothing once the branch or its city has closed, not the order before', async () => {
    const buyer = await customer();
    const before = await addPickupPoint(database.db);
    const point = await addPickupPoint(database.db);
    await order(before.id, buyer.email, buyer.id);
    await order(point.id, buyer.email, buyer.id);
    const setPoint = (isActive: boolean) =>
      database.db.update(pickupPoints).set({ isActive }).where(eq(pickupPoints.id, point.id));

    await setPoint(false);
    expect(await last(buyer.session)).toBeNull();
    await setPoint(true);
    expect((await last(buyer.session))?.point.id).toBe(point.id);
    await database.db
      .update(deliveryCities)
      .set({ isActive: false })
      .where(eq(deliveryCities.id, point.cityId));
    expect(await last(buyer.session)).toBeNull();
  });

  it("is never another customer's, and a guest order's only for a confirmed email", async () => {
    const [buyer, unverified, verified] = [
      await customer(),
      await customer(),
      await customer({ verified: true }),
    ];
    const point = await addPickupPoint(database.db);
    await order(point.id, buyer.email, buyer.id);
    await order(point.id, unverified.email, null);
    expect(await last(unverified.session)).toBeNull();
    expect(await last(verified.session)).toBeNull();
    await order(point.id, verified.email, null);
    expect((await last(verified.session))?.point.id).toBe(point.id);

    const anonymous = await app.inject({ method: 'GET', url: '/me/last-delivery' });
    expect(anonymous.statusCode).toBe(401);
  });
});
