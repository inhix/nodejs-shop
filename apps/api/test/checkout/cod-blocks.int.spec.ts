import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  adminCategorySchema,
  adminCodBlockListSchema,
  adminCodBlockSchema,
  adminOrderSchema,
  adminProductSchema,
  cartSchema,
  placedOrderSchema,
  problemDetailsSchema,
  sessionSchema,
  validationProblemSchema,
} from '@shop/contracts';
import type { PaymentMethod } from '@shop/contracts';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { parseConfig } from '../../src/config/config.js';
import { auditLog } from '../../src/platform/audit/audit.schema.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { UNUSED_CARD_PAYMENTS, UNUSED_STORAGE } from '../support/config.js';
import { addPickupPoint } from '../support/pickup-points.js';
import type { TestPickupPoint } from '../support/pickup-points.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { pastSecondFactor } from '../support/second-factor.js';

const PASSWORD = 'correct horse battery staple';

describe('blocking cash on delivery (real Postgres)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let staff: { id: string; token: string };
  let categoryId: string;
  let branch: TestPickupPoint;
  let counter = 0;
  const unique = (prefix: string) => `${prefix}-${String((counter += 1))}`;
  let nextPhone = 3_100_000;
  /** A fresh Ukrainian mobile number. */
  const phone = () => `+38050${String((nextPhone += 1))}`;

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
    const category = await as(staff, 'POST', '/admin/categories', {
      name: { uk: 'Блокування', en: 'Blocks' },
      slug: `cod-block-tests-${randomUUID().slice(0, 8)}`,
      parentId: null,
    });
    categoryId = adminCategorySchema.parse(category.json()).id;
    branch = await addPickupPoint(database.db);
  });

  afterAll(async () => {
    await app.close();
    await database.stop();
  });

  async function signIn(
    role: 'customer' | 'staff',
  ): Promise<{ id: string; email: string; token: string }> {
    const email = `${unique(role)}@example.com`;
    const [user] = await database.db
      .insert(users)
      .values({
        email,
        passwordHash: await hashPassword(PASSWORD),
        firstName: 'Test',
        lastName: 'User',
        role,
        emailVerifiedAt: new Date(),
      })
      .returning({ id: users.id });
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email, password: PASSWORD },
    });
    return {
      id: user?.id ?? '',
      email,
      token: await pastSecondFactor(database.db, sessionSchema.parse(login.json()).token),
    };
  }

  function as(
    who: { token: string } | undefined,
    method: 'GET' | 'POST' | 'DELETE',
    url: string,
    payload?: object,
  ) {
    const headers = who === undefined ? {} : { authorization: `Bearer ${who.token}` };
    return payload === undefined
      ? app.inject({ method, url, headers })
      : app.inject({ method, url, headers, payload });
  }

  const code = (response: { json: () => unknown }) =>
    problemDetailsSchema.parse(response.json()).code;

  /** Adds one product to the cart of `who` (a session) or a new guest cart. */
  async function cart(who?: { token: string }): Promise<Record<string, string>> {
    const product = adminProductSchema.parse(
      (
        await as(staff, 'POST', '/admin/products', {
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
    await app.inject({
      method: 'PUT',
      url: `/admin/variants/${variantId}/stock`,
      headers: { authorization: `Bearer ${staff.token}` },
      payload: { available: 20, expectedOnHand: 0, expectedReserved: 0, reason: 'received' },
    });
    const headers: Record<string, string> =
      who === undefined ? {} : { authorization: `Bearer ${who.token}` };
    const added = await app.inject({
      method: 'POST',
      url: '/store/cart/items',
      headers,
      payload: { variantId, quantity: 1 },
    });
    const token = cartSchema.parse(added.json()).cartToken;
    return token === undefined ? headers : { 'x-cart-token': token };
  }

  function checkout(
    headers: Record<string, string>,
    paymentMethod: PaymentMethod,
    customerPhone: string,
    email = `${unique('buyer')}@example.com`,
  ) {
    return app.inject({
      method: 'POST',
      url: '/store/checkout',
      headers: { ...headers, 'idempotency-key': randomUUID() },
      payload: {
        paymentMethod,
        customer: {
          lastName: 'Коваль',
          firstName: 'Олена',
          email,
          phone: customerPhone,
        },
        locale: 'uk',
        delivery: { pickupPointId: branch.id },
        expectedTotal: { amount: 10_000, currency: 'UAH' },
      },
    });
  }

  async function block(body: object) {
    return as(staff, 'POST', '/admin/cod-blocks', { reason: 'Двічі не забрав посилку', ...body });
  }

  describe('access', () => {
    it.each([
      ['GET', '/admin/cod-blocks'],
      ['POST', '/admin/cod-blocks'],
      ['DELETE', `/admin/cod-blocks/${randomUUID()}`],
    ] as const)('%s %s: 401 without a session, 403 for a customer', async (method, url) => {
      const payload = method === 'POST' ? { phone: phone(), reason: 'Тест' } : undefined;
      expect((await as(undefined, method, url, payload)).statusCode).toBe(401);
      const customer = await signIn('customer');
      const forbidden = await as(customer, method, url, payload);
      expect(forbidden.statusCode).toBe(403);
      expect(code(forbidden)).toBe('forbidden');
    });
  });

  it('blocks a phone in any spelling: COD is refused with a neutral message, card still works', async () => {
    const blocked = phone();
    const spelled = `0${blocked.slice(4, 6)} ${blocked.slice(6, 9)} ${blocked.slice(9, 11)} ${blocked.slice(11)}`;
    const created = await block({ phone: spelled });
    expect(created.statusCode).toBe(201);
    const body = adminCodBlockSchema.parse(created.json());
    expect(body).toMatchObject({
      phone: blocked,
      userId: null,
      createdBy: staff.id,
      liftedAt: null,
    });
    const audits = await database.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, body.id), eq(auditLog.action, 'cod_block.created')));
    expect(audits).toHaveLength(1);

    const cod = await checkout(await cart(), 'cod', blocked);
    expect(cod.statusCode).toBe(409);
    expect(problemDetailsSchema.parse(cod.json())).toMatchObject({
      code: 'cod_unavailable',
      detail: 'Cash on delivery isn’t available for this order. Please pay by card.',
    });
    expect((await checkout(await cart(), 'card', blocked)).statusCode).toBe(201);
    // Another phone is not affected.
    expect((await checkout(await cart(), 'cod', phone())).statusCode).toBe(201);
  });

  it('blocks an account, whatever phone it orders with', async () => {
    const customer = await signIn('customer');
    expect((await block({ userId: customer.id })).statusCode).toBe(201);

    const cod = await checkout(await cart(customer), 'cod', phone());

    expect(cod.statusCode).toBe(409);
    expect(code(cod)).toBe('cod_unavailable');
  });

  describe('a blocked account that signs out (#423 M7)', () => {
    it('is still refused as a guest with its email, however it is typed; card still works', async () => {
      const customer = await signIn('customer');
      const typed = ` ${customer.email.toUpperCase()} `;
      expect((await checkout(await cart(), 'cod', phone(), typed)).statusCode).toBe(201);
      const created = adminCodBlockSchema.parse((await block({ userId: customer.id })).json());

      const refused = await checkout(await cart(), 'cod', phone(), typed);
      expect(refused.statusCode).toBe(409);
      expect(code(refused)).toBe('cod_unavailable');
      // Nor from another account.
      const other = await checkout(
        await cart(await signIn('customer')),
        'cod',
        phone(),
        customer.email,
      );
      expect(code(other)).toBe('cod_unavailable');

      expect((await checkout(await cart(), 'card', phone(), typed)).statusCode).toBe(201);
      expect((await checkout(await cart(), 'cod', phone())).statusCode).toBe(201);
      await as(staff, 'DELETE', `/admin/cod-blocks/${created.id}`);
      expect((await checkout(await cart(), 'cod', phone(), typed)).statusCode).toBe(201);
    });

    it('cannot switch a guest card order with its email to cash on delivery', async () => {
      const customer = await signIn('customer');
      const placed = placedOrderSchema.parse(
        (await checkout(await cart(), 'card', phone(), customer.email)).json(),
      );
      await block({ userId: customer.id });

      const switched = await app.inject({
        method: 'POST',
        url: `/store/orders/${placed.orderId}/switch-to-cod`,
        headers: { 'x-order-token': placed.accessToken ?? '' },
      });

      expect(switched.statusCode).toBe(409);
      expect(code(switched)).toBe('cod_unavailable');
    });

    it('shows staff the account’s block on its guest order', async () => {
      const customer = await signIn('customer');
      const placed = placedOrderSchema.parse(
        (await checkout(await cart(), 'cod', phone(), customer.email)).json(),
      );
      const created = adminCodBlockSchema.parse((await block({ userId: customer.id })).json());

      const view = adminOrderSchema.parse(
        (await as(staff, 'GET', `/admin/orders/${placed.orderId}`)).json(),
      );

      expect(view.codBlocked).toBe(true);
      expect(view.codBlocks).toMatchObject([{ id: created.id, target: 'account' }]);
    });
  });

  it('refuses switching an account’s own unpaid card order to COD once it is blocked (TM10)', async () => {
    const customer = await signIn('customer');
    const placed = placedOrderSchema.parse(
      (await checkout(await cart(customer), 'card', phone())).json(),
    );
    await block({ userId: customer.id });

    const switched = await as(customer, 'POST', `/store/orders/${placed.orderId}/switch-to-cod`);

    expect(switched.statusCode).toBe(409);
    expect(code(switched)).toBe('cod_unavailable');
  });

  it('refuses switching an unpaid card order to COD for a blocked phone', async () => {
    const blocked = phone();
    const placed = placedOrderSchema.parse((await checkout(await cart(), 'card', blocked)).json());
    await block({ phone: blocked });

    const switched = await app.inject({
      method: 'POST',
      url: `/store/orders/${placed.orderId}/switch-to-cod`,
      headers: { 'x-order-token': placed.accessToken ?? '' },
    });

    expect(switched.statusCode).toBe(409);
    expect(code(switched)).toBe('cod_unavailable');
  });

  it('shows staff the flag on an order already open, and leaves the order alone', async () => {
    const blocked = phone();
    const placed = placedOrderSchema.parse((await checkout(await cart(), 'cod', blocked)).json());
    await block({ phone: blocked });

    const view = adminOrderSchema.parse(
      (await as(staff, 'GET', `/admin/orders/${placed.orderId}`)).json(),
    );

    expect(view).toMatchObject({ codBlocked: true, status: 'confirmed' });
  });

  it('tells staff why the order is blocked, by whom, and which block to lift (#429)', async () => {
    const customer = await signIn('customer');
    const blocked = phone();
    const placed = placedOrderSchema.parse(
      (await checkout(await cart(customer), 'cod', blocked)).json(),
    );
    const view = async () =>
      adminOrderSchema.parse((await as(staff, 'GET', `/admin/orders/${placed.orderId}`)).json());
    expect(await view()).toMatchObject({ codBlocked: false, codBlocks: [] });

    // Neither a stranger's block nor a lifted one belongs to this order.
    await block({ phone: phone() });
    const lifted = adminCodBlockSchema.parse((await block({ phone: blocked })).json());
    await as(staff, 'DELETE', `/admin/cod-blocks/${lifted.id}`);
    expect(await view()).toMatchObject({ codBlocked: false, codBlocks: [] });

    const byPhone = adminCodBlockSchema.parse((await block({ phone: blocked })).json());
    const byAccount = adminCodBlockSchema.parse(
      (await block({ userId: customer.id, reason: 'Не відповідає' })).json(),
    );
    const { codBlocked, codBlocks } = await view();
    expect(codBlocked).toBe(true);
    expect(codBlocks).toEqual([
      {
        id: byPhone.id,
        target: 'phone',
        reason: 'Двічі не забрав посилку',
        createdAt: byPhone.createdAt,
        createdByName: 'User Test',
      },
      {
        id: byAccount.id,
        target: 'account',
        reason: 'Не відповідає',
        createdAt: byAccount.createdAt,
        createdByName: 'User Test',
      },
    ]);

    // The customer's own page says nothing about it.
    const own = await as(customer, 'GET', `/me/orders/${placed.orderId}`);
    expect(own.statusCode).toBe(200);
    expect(own.body).not.toMatch(/codBlock|Двічі не забрав|Не відповідає/);
  });

  it('lifts a block, keeping its record: COD works again; lifting twice changes nothing', async () => {
    const blocked = phone();
    const created = adminCodBlockSchema.parse((await block({ phone: blocked })).json());

    const lifted = await as(staff, 'DELETE', `/admin/cod-blocks/${created.id}`);
    expect(lifted.statusCode).toBe(200);
    const body = adminCodBlockSchema.parse(lifted.json());
    expect(body.liftedBy).toBe(staff.id);
    // The record stays as it was: the reason and who added it.
    expect(body).toMatchObject({
      reason: created.reason,
      createdBy: created.createdBy,
      phone: blocked,
    });
    expect(body.liftedAt).not.toBeNull();
    const again = adminCodBlockSchema.parse(
      (await as(staff, 'DELETE', `/admin/cod-blocks/${created.id}`)).json(),
    );
    expect(again.liftedAt).toBe(body.liftedAt);

    expect((await checkout(await cart(), 'cod', blocked)).statusCode).toBe(201);
    // The phone can be blocked again; the history keeps both.
    expect((await block({ phone: blocked })).statusCode).toBe(201);
    const history = adminCodBlockListSchema.parse(
      (await as(staff, 'GET', `/admin/cod-blocks?phone=${encodeURIComponent(blocked)}`)).json(),
    );
    expect(history.items).toHaveLength(2);
    const active = adminCodBlockListSchema.parse(
      (
        await as(staff, 'GET', `/admin/cod-blocks?phone=${encodeURIComponent(blocked)}&active=true`)
      ).json(),
    );
    expect(active.items).toHaveLength(1);
  });

  it('refuses a second active block for the same phone with 409 cod_block_exists', async () => {
    const blocked = phone();
    await block({ phone: blocked });
    const again = await block({ phone: blocked });
    expect(again.statusCode).toBe(409);
    expect(code(again)).toBe('cod_block_exists');
  });

  it('refuses a second active block for the same account the same way (TM18 of #423)', async () => {
    const customer = await signIn('customer');
    expect((await block({ userId: customer.id })).statusCode).toBe(201);
    const again = await block({ userId: customer.id });
    expect(again.statusCode).toBe(409);
    expect(code(again)).toBe('cod_block_exists');
  });

  it('records who blocked and who lifted in the audit log, once each (TM19 of #423)', async () => {
    const created = adminCodBlockSchema.parse((await block({ phone: phone() })).json());
    const lifter = await signIn('staff');
    await as(lifter, 'DELETE', `/admin/cod-blocks/${created.id}`);
    await as(staff, 'DELETE', `/admin/cod-blocks/${created.id}`);

    const entries = await database.db
      .select({ action: auditLog.action, actor: auditLog.actorId })
      .from(auditLog)
      .where(eq(auditLog.entityId, created.id))
      .orderBy(auditLog.id);
    expect(entries).toEqual([
      { action: 'cod_block.created', actor: staff.id },
      { action: 'cod_block.lifted', actor: lifter.id },
    ]);
  });

  it.each([
    ['neither phone nor account', {}],
    ['both', { phone: '+380501111111', userId: randomUUID() }],
    ['a reason too short', { phone: '+380501111112', reason: 'ok' }],
  ])('refuses %s with 400', async (_case, body) => {
    const response = await as(staff, 'POST', '/admin/cod-blocks', {
      reason: 'Двічі не забрав посилку',
      ...body,
    });
    expect(response.statusCode).toBe(400);
    validationProblemSchema.parse(response.json());
  });

  it('names the field for a phone that is not Ukrainian, and for an unknown account', async () => {
    const badPhone = validationProblemSchema.parse((await block({ phone: '12345' })).json());
    expect(badPhone.errors).toMatchObject([{ pointer: '/phone', code: 'invalid_phone' }]);
    const noUser = validationProblemSchema.parse((await block({ userId: randomUUID() })).json());
    expect(noUser.errors).toMatchObject([{ pointer: '/userId', code: 'unknown_user' }]);
  });

  it('answers 404 for lifting no such block', async () => {
    expect((await as(staff, 'DELETE', `/admin/cod-blocks/${randomUUID()}`)).statusCode).toBe(404);
  });
});
