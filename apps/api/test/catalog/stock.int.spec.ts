import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  adminCategorySchema,
  adminProductSchema,
  adminVariantSchema,
  problemDetailsSchema,
  sessionSchema,
  variantStockSchema,
} from '@shop/contracts';
import type { AdminProduct, Role } from '@shop/contracts';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { productVariants } from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { stockLevels } from '../../src/inventory/inventory.schema.js';
import { auditLog } from '../../src/platform/audit/audit.schema.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { createTestDatabase, waitForLockWait } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { pastSecondFactor } from '../support/second-factor.js';

const PASSWORD = 'correct horse battery staple';
const BACKFILL = new URL(
  '../../migrations/0007_stock_levels_for_existing_variants.sql',
  import.meta.url,
);

describe('stock levels (real Postgres)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let staffToken: string;
  let categoryId: string;
  let counter = 0;

  beforeAll(async () => {
    database = await createTestDatabase();
    app = await createApp(
      parseConfig({
        ...UNUSED_STORAGE,
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        // Requests come from a trusted proxy (inject's 127.0.0.1), as behind Next.js and the
        // load balancer, so the request IDs these tests send are used (#100).
        TRUST_PROXY: '127.0.0.1',
        DATABASE_URL: database.url,
        REDIS_URL: 'redis://127.0.0.1:1',
      }),
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    staffToken = await tokenFor('staff');
    const category = await call('POST', '/admin/categories', { name: { uk: 'Склад' } });
    categoryId = adminCategorySchema.parse(category.json()).id;
  });

  afterAll(async () => {
    await app.close();
    await database.stop();
  });

  function unique(prefix: string): string {
    counter += 1;
    return `${prefix}-${String(counter)}`;
  }

  async function tokenFor(role: Role): Promise<string> {
    const email = `${unique('stock')}@example.com`;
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

  async function call(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    payload?: Record<string, unknown>,
    token = staffToken,
  ) {
    const headers = { authorization: `Bearer ${token}`, 'x-request-id': 'req-stock' };
    return payload === undefined
      ? app.inject({ method, url, headers })
      : app.inject({ method, url, headers, payload });
  }

  async function newProduct(): Promise<AdminProduct> {
    const response = await call('POST', '/admin/products', {
      categoryId,
      name: { uk: unique('Товар') },
      variants: [
        { sku: unique('SKU'), price: { amount: 100, currency: 'UAH' }, attributes: { size: 'S' } },
        { sku: unique('SKU'), price: { amount: 100, currency: 'UAH' }, attributes: { size: 'M' } },
      ],
    });
    return adminProductSchema.parse(response.json());
  }

  async function newVariantId(): Promise<string> {
    return (await newProduct()).variants[0]?.id ?? '';
  }

  async function setStock(variantId: string, body: Record<string, unknown>, token = staffToken) {
    return call('PUT', `/admin/variants/${variantId}/stock`, body, token);
  }

  function code(response: { json: () => unknown }): string {
    return problemDetailsSchema.parse(response.json()).code;
  }

  it('creates a stock row with every new variant, shown on the product', async () => {
    const product = await newProduct();
    expect(product.variants.map((variant) => variant.stock)).toEqual([
      { onHand: 0, reserved: 0, available: 0 },
      { onHand: 0, reserved: 0, available: 0 },
    ]);
    const added = await call('POST', `/admin/products/${product.id}/variants`, {
      sku: unique('SKU'),
      price: { amount: 100, currency: 'UAH' },
      attributes: { size: 'L' },
    });
    const addedId = adminVariantSchema.parse(added.json()).id;
    const rows = await database.db.select().from(stockLevels);
    for (const variantId of [...product.variants.map((variant) => variant.id), addedId]) {
      expect(rows.some((row) => row.variantId === variantId)).toBe(true);
    }
  });

  it('needs a session and the inventory permissions', async () => {
    const variantId = await newVariantId();
    const anonymous = await app.inject({
      method: 'GET',
      url: `/admin/variants/${variantId}/stock`,
    });
    expect(anonymous.statusCode).toBe(401);
    const customer = await tokenFor('customer');
    expect(
      (await call('GET', `/admin/variants/${variantId}/stock`, undefined, customer)).statusCode,
    ).toBe(403);
    const body = { available: 5, expectedOnHand: 0, expectedReserved: 0, reason: 'received' };
    expect((await setStock(variantId, body, customer)).statusCode).toBe(403);
  });

  it('sets the count, records why, and shows it on the variant', async () => {
    const product = await newProduct();
    const variantId = product.variants[0]?.id ?? '';
    const response = await setStock(variantId, {
      available: 20,
      expectedOnHand: 0,
      expectedReserved: 0,
      reason: 'received',
    });
    expect(response.statusCode).toBe(200);
    expect(variantStockSchema.parse(response.json())).toEqual({
      variantId,
      onHand: 20,
      reserved: 0,
      available: 20,
    });
    const [entry] = await database.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, variantId), eq(auditLog.entityType, 'stock_level')));
    expect(entry).toMatchObject({
      action: 'stock.received',
      entityType: 'stock_level',
      changes: { available: { from: 0, to: 20 }, onHand: { from: 0, to: 20 } },
      requestId: 'req-stock',
    });
    const reloaded = adminProductSchema.parse(
      (await call('GET', `/admin/products/${product.id}`)).json(),
    );
    expect(reloaded.variants[0]?.stock.onHand).toBe(20);
    expect(
      variantStockSchema.parse((await call('GET', `/admin/variants/${variantId}/stock`)).json())
        .onHand,
    ).toBe(20);
  });

  it('refuses a change based on an outdated count, with the current one', async () => {
    const variantId = await newVariantId();
    await setStock(variantId, {
      available: 10,
      expectedOnHand: 0,
      expectedReserved: 0,
      reason: 'count',
    });
    const stale = await setStock(variantId, {
      available: 12,
      expectedOnHand: 0,
      expectedReserved: 0,
      reason: 'count',
    });
    expect(stale.statusCode).toBe(409);
    expect(problemDetailsSchema.parse(stale.json())).toMatchObject({
      code: 'stock_changed',
      currentOnHand: 10,
    });
  });

  it('adds what orders reserved to a count that leaves it out (#484 W1)', async () => {
    const variantId = await newVariantId();
    const count = (available: number, expectedOnHand: number, expectedReserved: number) =>
      setStock(variantId, { available, expectedOnHand, expectedReserved, reason: 'count' });
    await count(10, 0, 0);
    await database.db
      .update(stockLevels)
      .set({ reserved: 6 })
      .where(eq(stockLevels.variantId, variantId));
    // An order placed after the page was opened: on hand is the same, but not what is free.
    const stale = await count(3, 10, 0);
    expect(stale.statusCode).toBe(409);
    expect(problemDetailsSchema.parse(stale.json())).toMatchObject({
      code: 'stock_changed',
      currentOnHand: 10,
      currentReserved: 6,
    });
    expect(variantStockSchema.parse((await count(3, 10, 6)).json())).toEqual({
      variantId,
      onHand: 9,
      reserved: 6,
      available: 3,
    });
    // An empty shelf leaves the goods of open orders.
    expect(variantStockSchema.parse((await count(0, 9, 6)).json())).toEqual({
      variantId,
      onHand: 6,
      reserved: 6,
      available: 0,
    });
    const entries = await database.db
      .select({ changes: auditLog.changes })
      .from(auditLog)
      .where(and(eq(auditLog.entityId, variantId), eq(auditLog.entityType, 'stock_level')))
      .orderBy(auditLog.id);
    expect(entries.slice(1).map((entry) => entry.changes)).toEqual([
      { available: { from: 4, to: 3 }, onHand: { from: 10, to: 9 } },
      { available: { from: 3, to: 0 }, onHand: { from: 9, to: 6 } },
    ]);
  });

  it('counts the largest amount on top of reserved goods, and can still correct it', async () => {
    const variantId = await newVariantId();
    const max = 1_000_000_000;
    await database.db
      .update(stockLevels)
      .set({ onHand: 5, reserved: 5 })
      .where(eq(stockLevels.variantId, variantId));
    const first = await setStock(variantId, {
      available: max,
      expectedOnHand: 5,
      expectedReserved: 5,
      reason: 'count',
    });
    expect(first.statusCode).toBe(200);
    const corrected = await setStock(variantId, {
      available: 1,
      expectedOnHand: max + 5,
      expectedReserved: 5,
      reason: 'correction',
    });
    expect(variantStockSchema.parse(corrected.json())).toMatchObject({ onHand: 6, available: 1 });
  });

  it('records nothing when the count does not change', async () => {
    const variantId = await newVariantId();
    expect(
      (
        await setStock(variantId, {
          available: 0,
          expectedOnHand: 0,
          expectedReserved: 0,
          reason: 'count',
        })
      ).statusCode,
    ).toBe(200);
    const entries = await database.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, variantId), eq(auditLog.entityType, 'stock_level')));
    expect(entries).toEqual([]);
  });

  it('rejects unknown reasons, negative counts, and unknown or deleted variants', async () => {
    const product = await newProduct();
    const [first, second] = product.variants;
    if (first === undefined || second === undefined) throw new Error('No variants');
    expect(
      (
        await setStock(first.id, {
          available: 1,
          expectedOnHand: 0,
          expectedReserved: 0,
          reason: 'stolen',
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await setStock(first.id, {
          available: -1,
          expectedOnHand: 0,
          expectedReserved: 0,
          reason: 'count',
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await setStock(randomUUID(), {
          available: 1,
          expectedOnHand: 0,
          expectedReserved: 0,
          reason: 'count',
        })
      ).statusCode,
    ).toBe(404);
    await call('DELETE', `/admin/variants/${second.id}?version=1`);
    expect(
      (
        await setStock(second.id, {
          available: 1,
          expectedOnHand: 0,
          expectedReserved: 0,
          reason: 'count',
        })
      ).statusCode,
    ).toBe(404);
    expect((await call('GET', `/admin/variants/${second.id}/stock`)).statusCode).toBe(404);
    expect((await call('GET', `/admin/variants/${randomUUID()}/stock`)).statusCode).toBe(404);
  });

  it('lets only one of two changes based on the same count win', async () => {
    const variantIds = await Promise.all(Array.from({ length: 10 }, () => newVariantId()));
    await Promise.all(
      variantIds.map(async (variantId) => {
        const responses = await Promise.all([
          setStock(variantId, {
            available: 5,
            expectedOnHand: 0,
            expectedReserved: 0,
            reason: 'count',
          }),
          setStock(variantId, {
            available: 7,
            expectedOnHand: 0,
            expectedReserved: 0,
            reason: 'count',
          }),
        ]);
        expect(responses.map((response) => response.statusCode).toSorted()).toEqual([200, 409]);
      }),
    );
  });

  it('sees a sale that commits while it waits, and refuses its outdated count', async () => {
    const variantId = await newVariantId();
    await setStock(variantId, {
      available: 10,
      expectedOnHand: 0,
      expectedReserved: 0,
      reason: 'count',
    });
    const sale = await database.pool.connect();
    try {
      // What checkout will do (Phase 3): lock the stock row and take a unit.
      await sale.query('BEGIN');
      await sale.query('SELECT 1 FROM stock_levels WHERE variant_id = $1 FOR UPDATE', [variantId]);
      const change = setStock(variantId, {
        available: 15,
        expectedOnHand: 10,
        expectedReserved: 0,
        reason: 'received',
      });
      // The request is waiting for the lock: Postgres reports it, no sleep needed (#109).
      await waitForLockWait(database.pool);
      await sale.query('UPDATE stock_levels SET on_hand = on_hand - 1 WHERE variant_id = $1', [
        variantId,
      ]);
      await sale.query('COMMIT');
      const response = await change;
      expect(response.statusCode).toBe(409);
      expect(problemDetailsSchema.parse(response.json())).toMatchObject({
        code: 'stock_changed',
        currentOnHand: 9,
      });
    } finally {
      // A no-op after COMMIT; after a failed assertion it frees the lock (#109).
      await sale.query('ROLLBACK');
      sale.release();
    }
  });

  it('gives variants from before #77 a stock row, once (migration 0007)', async () => {
    const product = await newProduct();
    // A variant as it could exist before #77: no stock row.
    const [legacy] = await database.db
      .insert(productVariants)
      .values({
        productId: product.id,
        sku: unique('LEGACY'),
        priceAmount: 100,
        attributes: { size: 'L' },
      })
      .returning({ id: productVariants.id });
    if (legacy === undefined) throw new Error('No variant inserted');
    const migration = readFileSync(BACKFILL, 'utf8');
    await database.pool.query(migration);
    await database.pool.query(migration);
    const rows = await database.db
      .select()
      .from(stockLevels)
      .where(eq(stockLevels.variantId, legacy.id));
    expect(rows).toEqual([expect.objectContaining({ onHand: 0, reserved: 0 })]);
    // Leaves rows that already exist untouched.
    expect(
      code(
        await setStock(legacy.id, {
          available: 1,
          expectedOnHand: 1,
          expectedReserved: 0,
          reason: 'count',
        }),
      ),
    ).toBe('stock_changed');
  });
});
