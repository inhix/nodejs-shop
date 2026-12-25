import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  adminOrderSchema,
  problemDetailsSchema,
  sessionSchema,
  validationProblemSchema,
} from '@shop/contracts';
import type { PaymentMethod, Role } from '@shop/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { categories, products, productVariants } from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { stockLevels } from '../../src/inventory/inventory.schema.js';
import { orders } from '../../src/orders/orders.schema.js';
import { OrdersService } from '../../src/orders/orders.service.js';
import { auditLog } from '../../src/platform/audit/audit.schema.js';
import { pickupPoints, shipments } from '../../src/shipping/shipping.schema.js';
import { ShipmentsService } from '../../src/shipping/shipments.service.js';
import { ShippingService } from '../../src/shipping/shipping.service.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { gate } from '../support/locks.js';
import { addPickupPoint } from '../support/pickup-points.js';
import { createTestDatabase, waitForLockWait } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { pastSecondFactor } from '../support/second-factor.js';

const PASSWORD = 'correct horse battery staple';
const PRICE = 90_000;

describe('staff correct the delivery of an order (real Postgres) (#470 S5)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let staff: { id: string; session: string };
  let customer: { id: string; session: string };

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
    staff = await signIn('staff');
    customer = await signIn('customer');
  });

  afterAll(async () => {
    await app.close();
    await database.stop();
  });

  async function signIn(role: Role): Promise<{ id: string; session: string }> {
    const email = `${role}-${randomUUID()}@example.com`;
    const [user] = await database.db
      .insert(users)
      .values({
        email,
        passwordHash: await hashPassword(PASSWORD),
        firstName: 'T',
        lastName: 'T',
        role,
      })
      .returning({ id: users.id });
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email, password: PASSWORD },
    });
    const { token } = sessionSchema.parse(login.json());
    return {
      id: user?.id ?? '',
      session: role === 'staff' ? await pastSecondFactor(database.db, token) : token,
    };
  }

  /** An order to a branch, placed as checkout does; without a point as before #245. */
  async function place(
    paymentMethod: PaymentMethod = 'cod',
    { total = PRICE, withPoint = true } = {},
  ): Promise<{ id: string; pointId: string }> {
    const point = await addPickupPoint(database.db);
    const [category] = await database.db
      .insert(categories)
      .values({ slug: `cat-${randomUUID()}`, name: { uk: 'Тканини' } })
      .returning();
    const [product] = await database.db
      .insert(products)
      .values({ categoryId: category?.id ?? '', slug: `p-${randomUUID()}`, name: { uk: 'Льон' } })
      .returning();
    const [variant] = await database.db
      .insert(productVariants)
      .values({ productId: product?.id ?? '', sku: `SKU-${randomUUID()}`, priceAmount: total })
      .returning();
    const variantId = variant?.id ?? '';
    await database.db.insert(stockLevels).values({ variantId, onHand: 5 });
    const { id } = await database.db.transaction((tx) =>
      app.get(OrdersService).placeOrder(
        {
          userId: null,
          paymentMethod,
          customer: {
            email: 'olena@example.com',
            phone: '+380501234567',
            lastName: 'Коваль',
            firstName: 'Олена',
            paternalName: 'Петрівна',
          },
          ...(withPoint && {
            delivery: {
              pickupPointId: point.id,
              snapshot: {
                carrier: 'nova_poshta' as const,
                kind: 'branch' as const,
                number: '1',
                name: 'Відділення №1',
                shortAddress: 'Львів, вул. Стара, 1',
                city: 'Львів',
                region: 'Львівська',
              },
            },
          }),
          locale: 'uk',
          lines: [
            {
              variantId,
              productName: { uk: 'Льон' },
              sku: 'LEN',
              attributes: {},
              unitPriceAmount: total,
              quantity: 1,
            },
          ],
          discountAmount: 0,
          shippingAmount: 0,
          paymentDueAt: paymentMethod === 'card' ? new Date(Date.now() + 1_800_000) : null,
        },
        tx,
      ),
    );
    return { id, pointId: point.id };
  }

  const change = (orderId: string, payload: object, session: string | undefined = staff.session) =>
    app.inject({
      method: 'PATCH',
      url: `/admin/orders/${orderId}/delivery`,
      headers: { authorization: `Bearer ${session}` },
      payload,
    });

  const code = (response: { json: () => unknown }) =>
    problemDetailsSchema.parse(response.json()).code;

  async function stored(orderId: string) {
    const [row] = await database.db.select().from(orders).where(eq(orders.id, orderId));
    if (row === undefined) throw new Error('no order');
    return row;
  }

  const audits = (orderId: string) =>
    database.db.select().from(auditLog).where(eq(auditLog.entityId, orderId));

  const addShipment = (orderId: string, pickupPointId: string, status: 'queued' | 'failed') =>
    database.db.insert(shipments).values({
      orderId,
      pickupPointId,
      carrier: 'nova_poshta',
      status,
      weightGrams: 1000,
      lengthCm: 30,
      widthCm: 20,
      heightCm: 10,
      declaredValueAmount: PRICE,
    });

  it('changes the point, phone and name together, and what the waybill will use', async () => {
    const order = await place();
    const point = await addPickupPoint(database.db, { number: '77' });

    const response = await change(order.id, {
      pickupPointId: point.id,
      phone: '067 111 22 33',
      lastName: 'Кам’янська',
      firstName: 'Ольга',
      paternalName: null,
    });

    expect(response.statusCode).toBe(200);
    expect(adminOrderSchema.parse(response.json())).toMatchObject({
      status: 'confirmed',
      customer: {
        lastName: "Кам'янська",
        firstName: 'Ольга',
        paternalName: null,
        phone: '+380671112233',
        email: 'olena@example.com',
      },
      delivery: { number: '77', kind: 'branch', city: 'Київ' },
    });
    expect(await app.get(OrdersService).orderForShipment(order.id)).toMatchObject({
      pickupPointId: point.id,
      phone: '+380671112233',
      lastName: "Кам'янська",
    });
    // Who and what, without the customer's name or phone in full.
    expect(await audits(order.id)).toMatchObject([
      {
        action: 'order.delivery_changed',
        actorId: staff.id,
        changes: {
          pickupPointId: { from: order.pointId, to: point.id },
          phone: { from: '***4567', to: '***2233' },
          lastName: { from: 'К***', to: 'К***' },
          firstName: { from: 'О***', to: 'О***' },
          paternalName: { from: 'П***', to: null },
        },
      },
    ]);
  });

  it('changes only what is given, also when the current branch has closed', async () => {
    const order = await place();
    await database.db
      .update(pickupPoints)
      .set({ isActive: false })
      .where(eq(pickupPoints.id, order.pointId));

    const response = await change(order.id, {
      phone: '0671112233',
      pickupPointId: order.pointId,
    });

    expect(response.statusCode).toBe(200);
    expect(await stored(order.id)).toMatchObject({
      customerPhone: '+380671112233',
      customerLastName: 'Коваль',
      customerPaternalName: 'Петрівна',
      pickupPointId: order.pointId,
      deliverySnapshot: { city: 'Львів' },
    });
  });

  it('writes nothing when the order already has the values', async () => {
    const order = await place();
    const before = await stored(order.id);
    expect((await change(order.id, { phone: '050 123 45 67' })).statusCode).toBe(200);
    expect(await stored(order.id)).toEqual(before);
    expect(await audits(order.id)).toEqual([]);
  });

  it('gives an old order without a pickup point one', async () => {
    const order = await place('cod', { withPoint: false });
    expect((await change(order.id, { pickupPointId: order.pointId })).statusCode).toBe(200);
    expect((await stored(order.id)).deliverySnapshot).toMatchObject({ city: 'Київ' });
  });

  it('refuses while there is a waybill, and allows it again after a refused one', async () => {
    const order = await place();
    await addShipment(order.id, order.pointId, 'queued');
    const refused = await change(order.id, { firstName: 'Ольга' });
    expect(refused.statusCode).toBe(409);
    expect(code(refused)).toBe('shipment_exists');
    expect((await stored(order.id)).customerFirstName).toBe('Олена');

    await database.db.delete(shipments).where(eq(shipments.orderId, order.id));
    await addShipment(order.id, order.pointId, 'failed');
    expect((await change(order.id, { firstName: 'Ольга' })).statusCode).toBe(200);
  });

  it('waits for a waybill being asked for, and is then refused', async () => {
    const order = await place();
    const held = gate();
    const locked = gate();
    const waybill = database.db.transaction(async (tx) => {
      // What asking for a waybill does first: it locks the order, then inserts the shipment.
      await app.get(OrdersService).orderForShipment(order.id, tx);
      locked.open();
      await held.opened;
      await tx.insert(shipments).values({
        orderId: order.id,
        pickupPointId: order.pointId,
        carrier: 'nova_poshta',
        weightGrams: 1000,
        lengthCm: 30,
        widthCm: 20,
        heightCm: 10,
        declaredValueAmount: PRICE,
      });
    });
    await locked.opened;
    const changing = change(order.id, { firstName: 'Ольга' });
    await waitForLockWait(database.pool);
    held.open();
    await waybill;

    expect(code(await changing)).toBe('shipment_exists');
    expect(
      await database.db.transaction((tx) =>
        app.get(ShipmentsService).hasLiveShipment(order.id, tx),
      ),
    ).toBe(true);
  });

  it('keeps a customer from switching to cash on delivery an order just moved to a locker', async () => {
    const order = await place('card');
    await database.db
      .update(orders)
      .set({
        userId: customer.id,
        accessTokenHash: null,
        // Its own: the other tests' orders use up the limit per phone.
        customerPhone: '+380931112244',
      })
      .where(eq(orders.id, order.id));
    const locker = await addPickupPoint(database.db, { kind: 'locker' });
    const held = gate();
    const locked = gate();
    const moving = database.db.transaction(async (tx) => {
      // What the staff change does: it locks the order, then stores the new point.
      const current = await app.get(OrdersService).orderForShipment(order.id, tx);
      locked.open();
      await held.opened;
      const point = await app.get(ShippingService).pointForOrder(locker.id, tx);
      if (current === undefined || point === undefined) throw new Error('no order or point');
      await app.get(OrdersService).changeDelivery(order.id, { ...current, point }, tx);
    });
    await locked.opened;
    const switching = app.inject({
      method: 'POST',
      url: `/store/orders/${order.id}/switch-to-cod?locale=uk`,
      headers: { authorization: `Bearer ${customer.session}` },
    });
    try {
      await waitForLockWait(database.pool);
    } finally {
      held.open();
    }
    await moving;

    const refused = await switching;
    expect([refused.statusCode, code(refused)]).toEqual([409, 'cod_not_available_at_locker']);
    const { paymentMethod, status } = await stored(order.id);
    expect([paymentMethod, status]).toEqual(['card', 'pending_payment']);
  });

  it('refuses a cancelled order', async () => {
    const order = await place();
    await database.db.transaction((tx) =>
      app
        .get(OrdersService)
        .applyEvent(order.id, { type: 'cancel_requested', actor: 'staff' }, null, tx),
    );
    const response = await change(order.id, { firstName: 'Ольга' });
    expect(response.statusCode).toBe(409);
    expect(code(response)).toBe('delivery_not_changeable');
  });

  it.each([
    ['a closed point', 'card', PRICE, { active: false }, 409, 'pickup_point_unavailable'],
    ['a locker for COD', 'cod', PRICE, { kind: 'locker' }, 400, 'cod_not_available_at_locker'],
    [
      'a locker for an order over 29,000 UAH',
      'card',
      2_900_100,
      { kind: 'locker' },
      400,
      'order_too_valuable_for_locker',
    ],
  ] as const)('refuses %s', async (_case, method, total, options, status, problem) => {
    const order = await place(method, { total });
    const point = await addPickupPoint(database.db, options);
    const response = await change(order.id, { pickupPointId: point.id, firstName: 'Ольга' });
    expect(response.statusCode).toBe(status);
    expect(code(response)).toBe(problem);
    expect(await stored(order.id)).toMatchObject({
      pickupPointId: order.pointId,
      customerFirstName: 'Олена',
    });
  });

  it('names every bad field, and refuses an empty change', async () => {
    const order = await place();
    const response = await change(order.id, {
      lastName: 'Koval',
      firstName: 'Olena',
      paternalName: 'P',
      phone: '044 123 45 67',
    });
    expect(response.statusCode).toBe(400);
    expect(
      validationProblemSchema
        .parse(response.json())
        .errors.map((error) => [error.pointer, error.code]),
    ).toEqual([
      ['/lastName', 'cyrillic_required'],
      ['/firstName', 'cyrillic_required'],
      ['/paternalName', 'cyrillic_required'],
      ['/phone', 'invalid_phone'],
    ]);
    expect((await change(order.id, {})).statusCode).toBe(400);
  });

  it('answers 403 for a customer and 404 for an unknown order', async () => {
    const order = await place();
    const forbidden = await change(order.id, { firstName: 'Ольга' }, customer.session);
    expect(forbidden.statusCode).toBe(403);
    expect((await change(randomUUID(), { firstName: 'Ольга' })).statusCode).toBe(404);
    expect((await stored(order.id)).customerFirstName).toBe('Олена');
  });
});
