import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  adminCategorySchema,
  adminProductSchema,
  imageUploadSchema,
  problemDetailsSchema,
  sessionSchema,
} from '@shop/contracts';
import type { AdminCategory } from '@shop/contracts';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { parseConfig } from '../../src/config/config.js';
import { PG_POOL } from '../../src/database/database.module.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { createTestDatabase, waitForLockWait } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { pastSecondFactor } from '../support/second-factor.js';

const PASSWORD = 'correct horse battery staple';

/** Fails the test instead of letting a request wait forever. */
async function within<T>(ms: number, request: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      request,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`No answer within ${String(ms)} ms`));
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

describe('IDs, category loops and database timeouts (#105)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let headers: Record<string, string>;
  let counter = 0;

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
    const email = 'ids-staff@example.com';
    await database.db.insert(users).values({
      email,
      passwordHash: await hashPassword(PASSWORD),
      firstName: 'Staff',
      lastName: 'Member',
      role: 'staff',
    });
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email, password: PASSWORD },
    });
    headers = {
      authorization: `Bearer ${await pastSecondFactor(database.db, sessionSchema.parse(login.json()).token)}`,
    };
  });

  afterAll(async () => {
    await app.close();
    await database.stop();
  });

  function unique(prefix: string): string {
    counter += 1;
    return `${prefix}${String(counter)}`;
  }

  async function category(parentId: string | null = null): Promise<AdminCategory> {
    const response = await app.inject({
      method: 'POST',
      url: '/admin/categories',
      headers,
      payload: { name: { uk: unique('Категорія ') }, slug: unique('cat-'), parentId },
    });
    expect(response.statusCode).toBe(201);
    return adminCategorySchema.parse(response.json());
  }

  it('refuses moving a category under its own child given in upper case', async () => {
    const parent = await category();
    const child = await category(parent.id);
    const response = await app.inject({
      method: 'PATCH',
      url: `/admin/categories/${parent.id}`,
      headers,
      payload: { version: parent.version, parentId: child.id.toUpperCase() },
    });
    expect(response.statusCode).toBe(409);
    expect(problemDetailsSchema.parse(response.json()).code).toBe('category_cycle');
  });

  it('treats an upper-case ID equal to the current one as no change', async () => {
    const parent = await category();
    const child = await category(parent.id);
    const response = await app.inject({
      method: 'PATCH',
      url: `/admin/categories/${child.id.toUpperCase()}`,
      headers,
      payload: { version: child.version, parentId: parent.id.toUpperCase() },
    });
    expect(response.statusCode).toBe(200);
    expect(adminCategorySchema.parse(response.json()).version).toBe(child.version);
  });

  it('gives an upload form with a lower-case key for an upper-case product ID', async () => {
    const shop = await category();
    const created = await app.inject({
      method: 'POST',
      url: '/admin/products',
      headers,
      payload: {
        categoryId: shop.id.toUpperCase(),
        name: { uk: unique('Товар ') },
        variants: [{ sku: unique('IDS-'), price: { amount: 100, currency: 'UAH' } }],
      },
    });
    expect(created.statusCode).toBe(201);
    const product = adminProductSchema.parse(created.json());
    const response = await app.inject({
      method: 'POST',
      url: `/admin/products/${product.id.toUpperCase()}/images/uploads`,
      headers,
      payload: { contentType: 'image/png' },
    });
    expect(response.statusCode).toBe(200);
    expect(imageUploadSchema.parse(response.json()).key).toMatch(
      new RegExp(`^products/${product.id}/`),
    );
  });

  it('keeps answering when a category loop exists in the database', async () => {
    // Stands in for a loop that got in some other way; the API itself now refuses it.
    const a = await category();
    const b = await category(a.id);
    // An active product elsewhere: the storefront then checks each product's category against
    // the loop's subtree, which without a bound would never end.
    const elsewhere = await category();
    const product = await app.inject({
      method: 'POST',
      url: '/admin/products',
      headers,
      payload: {
        categoryId: elsewhere.id,
        name: { uk: unique('Активний ') },
        status: 'active',
        variants: [{ sku: unique('LOOP-'), price: { amount: 100, currency: 'UAH' } }],
      },
    });
    expect(product.statusCode).toBe(201);
    await database.pool.query('UPDATE categories SET parent_id = $1 WHERE id = $2', [b.id, a.id]);

    const list = await within(
      5_000,
      app.inject({ method: 'GET', url: `/store/products?category=${a.slug}` }),
    );
    expect(list.statusCode).toBe(200);

    const under = await within(
      5_000,
      app.inject({
        method: 'POST',
        url: '/admin/categories',
        headers,
        payload: { name: { uk: unique('Під петлею ') }, parentId: b.id },
      }),
    );
    expect(under.statusCode).toBeGreaterThanOrEqual(400);
    expect(under.statusCode).toBeLessThan(500);

    const move = await within(
      5_000,
      app.inject({
        method: 'PATCH',
        url: `/admin/categories/${b.id}`,
        headers,
        // A move reads the category's subtree, which the loop would make endless.
        payload: { version: b.version, parentId: null },
      }),
    );
    // Refused (the looped subtree looks too deep), but answered.
    expect(move.statusCode).toBe(409);
  });

  it("sets the pool's statement, lock and idle-in-transaction timeouts", async () => {
    const pool = app.get<Pool>(PG_POOL);
    const { rows } = await pool.query<{ statement: string; lock: string; idle: string }>(
      `SELECT current_setting('statement_timeout') AS statement,
              current_setting('lock_timeout') AS lock,
              current_setting('idle_in_transaction_session_timeout') AS idle`,
    );
    // The last ends a transaction left open by a bug, with its row locks (#113, D9).
    expect(rows[0]).toEqual({ statement: '10s', lock: '5s', idle: '1min' });
  });

  it('answers 503 database_busy when a lock is held longer than the lock timeout', async () => {
    const shop = await category();
    const created = await app.inject({
      method: 'POST',
      url: '/admin/products',
      headers,
      payload: {
        categoryId: shop.id,
        name: { uk: unique('Заблокований ') },
        variants: [{ sku: unique('BUSY-'), price: { amount: 100, currency: 'UAH' } }],
      },
    });
    const product = adminProductSchema.parse(created.json());
    const other = await database.pool.connect();
    try {
      await other.query('BEGIN');
      // Longer than the app's lock timeout; the test helper's 10 s is for the test's own client.
      await other.query('SET LOCAL lock_timeout = 0');
      await other.query('SELECT id FROM products WHERE id = $1 FOR UPDATE', [product.id]);
      const edit = app.inject({
        method: 'PATCH',
        url: `/admin/products/${product.id}`,
        headers,
        payload: { version: product.version, status: 'active' },
      });
      await waitForLockWait(database.pool);
      const started = Date.now();
      const response = await within(9_000, edit);
      expect(response.statusCode).toBe(503);
      expect(problemDetailsSchema.parse(response.json()).code).toBe('database_busy');
      expect(response.headers['retry-after']).toBe('5');
      expect(Date.now() - started).toBeLessThan(6_000);
    } finally {
      await other.query('ROLLBACK');
      other.release();
    }
  }, 20_000);

  it('answers 503 database_busy when no database connection becomes free (#548)', async () => {
    const pool = app.get<Pool>(PG_POOL);
    const held = await Promise.all(Array.from({ length: pool.options.max }, () => pool.connect()));
    try {
      const response = await within(9_000, app.inject({ method: 'GET', url: '/store/categories' }));
      expect(response.statusCode).toBe(503);
      expect(problemDetailsSchema.parse(response.json()).code).toBe('database_busy');
      expect(response.headers['retry-after']).toBe('5');
    } finally {
      for (const client of held) client.release();
    }
    const after = await app.inject({ method: 'GET', url: '/store/categories' });
    expect(after.statusCode).toBe(200);
  });

  it('answers 503 database_busy when Postgres ends it to break a deadlock (#484 W2)', async () => {
    const shop = await category();
    const created = await app.inject({
      method: 'POST',
      url: '/admin/products',
      headers,
      payload: {
        categoryId: shop.id,
        name: { uk: unique('Взаємне блокування ') },
        variants: [{ sku: unique('DEAD-'), price: { amount: 100, currency: 'UAH' } }],
      },
    });
    const product = adminProductSchema.parse(created.json());
    const variantId = product.variants[0]?.id ?? '';
    const other = await database.pool.connect();
    try {
      await other.query('BEGIN');
      // Checked late here, so that Postgres finds the app's side first and ends that one.
      await other.query("SET LOCAL deadlock_timeout = '30s'");
      // Checkout's order: the variant, then its product. A staff edit locks the product first.
      await other.query('SELECT id FROM product_variants WHERE id = $1 FOR SHARE', [variantId]);
      const edit = app.inject({
        method: 'PATCH',
        url: `/admin/variants/${variantId}`,
        headers,
        payload: { version: 1, sku: unique('DEAD-') },
      });
      await waitForLockWait(database.pool);
      const checkout = other.query('SELECT id FROM products WHERE id = $1 FOR SHARE', [product.id]);

      const response = await within(9_000, edit);

      expect(response.statusCode).toBe(503);
      expect(problemDetailsSchema.parse(response.json()).code).toBe('database_busy');
      expect(response.headers['retry-after']).toBe('5');
      expect((await checkout).rowCount).toBe(1);
    } finally {
      await other.query('ROLLBACK');
      other.release();
    }
  }, 20_000);
});
