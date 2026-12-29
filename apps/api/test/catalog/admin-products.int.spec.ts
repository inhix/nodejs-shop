import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  adminCategorySchema,
  adminProductListSchema,
  adminProductSchema,
  adminVariantSchema,
  problemDetailsSchema,
  productDetailSchema,
  sessionSchema,
  validationProblemSchema,
} from '@shop/contracts';
import type { AdminProduct, Role } from '@shop/contracts';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { productDetails, productVariants } from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { productImages } from '../../src/catalog/catalog.schema.js';
import { auditLog } from '../../src/platform/audit/audit.schema.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { createTestDatabase, waitForLockWait } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { pastSecondFactor } from '../support/second-factor.js';

const PASSWORD = 'correct horse battery staple';

describe('admin products and variants (real Postgres)', () => {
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
        DATABASE_URL: database.url,
        REDIS_URL: 'redis://127.0.0.1:1',
      }),
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    staffToken = await tokenFor('staff');
    categoryId = await newCategory();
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
    const email = `${unique('prod')}@example.com`;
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

  function bearer(token = staffToken) {
    return { authorization: `Bearer ${token}` };
  }

  async function call(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    payload?: Record<string, unknown>,
  ) {
    return payload === undefined
      ? app.inject({ method, url, headers: bearer() })
      : app.inject({ method, url, headers: bearer(), payload });
  }

  async function newCategory(): Promise<string> {
    const response = await call('POST', '/admin/categories', { name: { uk: unique('Категорія') } });
    return adminCategorySchema.parse(response.json()).id;
  }

  function variant(attributes: Record<string, string> = {}, amount = 12_500) {
    return { sku: unique('SKU'), price: { amount, currency: 'UAH' }, attributes };
  }

  async function createProduct(body: Record<string, unknown> = {}) {
    return call('POST', '/admin/products', {
      categoryId,
      name: { uk: unique('Товар') },
      variants: [variant({ size: 'M' })],
      ...body,
    });
  }

  async function created(body: Record<string, unknown> = {}): Promise<AdminProduct> {
    const response = await createProduct(body);
    expect(response.statusCode).toBe(201);
    return adminProductSchema.parse(response.json());
  }

  function code(response: { json: () => unknown }): string {
    return problemDetailsSchema.parse(response.json()).code;
  }

  async function auditActions(entityId: string): Promise<string[]> {
    const rows = await database.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, entityId))
      .orderBy(auditLog.createdAt, auditLog.id);
    return rows.map((row) => row.action);
  }

  describe('access', () => {
    it('needs a session and the catalog permission on every route, changing nothing (#109)', async () => {
      const product = await created({ variants: [variant({ size: 'S' }), variant({ size: 'M' })] });
      const variantId = product.variants[0]?.id ?? '';
      const routes = [
        ['GET', '/admin/products', undefined],
        ['POST', '/admin/products', { categoryId, name: { uk: 'Ні' }, variants: [variant()] }],
        ['GET', `/admin/products/${product.id}`, undefined],
        ['PATCH', `/admin/products/${product.id}`, { version: 1, status: 'active' }],
        ['DELETE', `/admin/products/${product.id}?version=1`, undefined],
        ['POST', `/admin/products/${product.id}/variants`, variant({ size: 'L' })],
        ['PATCH', `/admin/variants/${variantId}`, { version: 1, sku: unique('NEW') }],
        ['DELETE', `/admin/variants/${variantId}?version=1`, undefined],
      ] as const;
      const customer = await tokenFor('customer');
      for (const [method, url, payload] of routes) {
        for (const token of [undefined, customer]) {
          const headers = token === undefined ? {} : bearer(token);
          const response =
            payload === undefined
              ? await app.inject({ method, url, headers })
              : await app.inject({ method, url, headers, payload });
          expect(response.statusCode, `${method} ${url}`).toBe(token === undefined ? 401 : 403);
        }
      }
      const after = adminProductSchema.parse(
        (await call('GET', `/admin/products/${product.id}`)).json(),
      );
      expect(after.version).toBe(1);
      expect(after.status).toBe('draft');
      expect(after.variants.map((item) => [item.id, item.version])).toEqual(
        product.variants.map((item) => [item.id, 1]),
      );
    });
  });

  describe('POST /admin/products', () => {
    it('creates a draft product with its variants and audits both', async () => {
      const response = await createProduct({
        name: { uk: 'Чорна сукня' },
        variants: [variant({ size: 'S' }), variant({ size: 'M' }, 13_000)],
      });
      expect(response.statusCode).toBe(201);
      const product = adminProductSchema.parse(response.json());
      expect(product).toMatchObject({ slug: 'chorna-suknia', status: 'draft', version: 1 });
      expect(product.variants.map((item) => item.price)).toEqual([
        { amount: 12_500, currency: 'UAH' },
        { amount: 13_000, currency: 'UAH' },
      ]);
      expect(await auditActions(product.id)).toEqual(['product.created']);
      for (const item of product.variants) {
        expect(await auditActions(item.id)).toEqual(['variant.created']);
      }
    });

    it('refuses a SKU repeated within one new product, at the repeated variant (#111)', async () => {
      const sku = unique('TWICE');
      const response = await createProduct({
        variants: [
          { sku, price: { amount: 100, currency: 'UAH' }, attributes: { size: 'S' } },
          { sku, price: { amount: 100, currency: 'UAH' }, attributes: { size: 'M' } },
        ],
      });
      expect(response.statusCode).toBe(400);
      expect(validationProblemSchema.parse(response.json()).errors).toEqual([
        {
          in: 'body',
          pointer: '/variants/1/sku',
          code: 'duplicate_sku',
          detail: expect.any(String) as string,
        },
      ]);
    });

    it('refuses two variants with the same attributes, whatever the key order', async () => {
      const response = await createProduct({
        variants: [variant({ size: 'M', color: 'black' }), variant({ color: 'black', size: 'M' })],
      });
      expect(response.statusCode).toBe(409);
      expect(code(response)).toBe('duplicate_variant');
    });

    it('answers 409 for a taken SKU or slug, creating nothing', async () => {
      const first = await created();
      const sku = first.variants[0]?.sku ?? '';
      const slug = unique('slug');
      const skuTaken = await createProduct({ slug, variants: [{ ...variant(), sku }] });
      expect(code(skuTaken)).toBe('sku_taken');
      // The product row of the refused request was rolled back with it, so its slug is free.
      expect((await createProduct({ slug })).statusCode).toBe(201);
      expect(code(await createProduct({ slug: first.slug }))).toBe('slug_taken');
    });

    it('rejects an unknown or deleted category, other currencies and no variants', async () => {
      const unknown = await createProduct({ categoryId: randomUUID() });
      expect(validationProblemSchema.parse(unknown.json()).errors[0]).toMatchObject({
        pointer: '/categoryId',
        code: 'unknown_category',
      });
      const deleted = await newCategory();
      await call('DELETE', `/admin/categories/${deleted}?version=1`);
      expect((await createProduct({ categoryId: deleted })).statusCode).toBe(400);
      const euro = await createProduct({
        variants: [{ ...variant(), price: { amount: 100, currency: 'EUR' } }],
      });
      expect(euro.statusCode).toBe(400);
      expect((await createProduct({ variants: [] })).statusCode).toBe(400);
      // Whole kopiykas only: a fraction would be rounded somewhere along the way (#128).
      const fraction = await createProduct({
        variants: [{ ...variant(), price: { amount: 1250.5, currency: 'UAH' } }],
      });
      expect(validationProblemSchema.parse(fraction.json()).errors[0]).toMatchObject({
        pointer: '/variants/0/price/amount',
      });
    });

    it('waits while the category is being deleted, then refuses it', async () => {
      const doomed = await newCategory();
      const other = await database.pool.connect();
      try {
        // What a category delete holds while it runs.
        await other.query('BEGIN');
        await other.query('SELECT id FROM categories WHERE id = $1 FOR UPDATE', [doomed]);
        const create = createProduct({ categoryId: doomed });
        // The request is waiting for the lock: Postgres reports it, no sleep needed (#109).
        await waitForLockWait(database.pool);
        await other.query('UPDATE categories SET deleted_at = now() WHERE id = $1', [doomed]);
        await other.query('COMMIT');
        expect((await create).statusCode).toBe(400);
      } finally {
        // A no-op after COMMIT; after a failed assertion it frees the lock (#109).
        await other.query('ROLLBACK');
        other.release();
      }
    });
  });

  describe('GET /admin/products', () => {
    it('lists newest first with filters, search and variant counts, page by page', async () => {
      const listCategory = await newCategory();
      const made: AdminProduct[] = [];
      for (let index = 0; index < 3; index += 1) {
        made.push(
          await created({
            categoryId: listCategory,
            variants: [variant({ size: 'S' }), variant({ size: 'M' })],
          }),
        );
      }
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const query: string = cursor === null ? '' : `&cursor=${cursor}`;
        const page = adminProductListSchema.parse(
          (await call('GET', `/admin/products?limit=2&categoryId=${listCategory}${query}`)).json(),
        );
        expect(page.items.every((item) => item.variantCount === 2)).toBe(true);
        seen.push(...page.items.map((item) => item.id));
        cursor = page.nextCursor;
      } while (cursor !== null);
      expect(seen).toEqual(made.map((product) => product.id).toReversed());

      const target = made[1];
      if (target === undefined) throw new Error('No product');
      const byName = await call(
        'GET',
        `/admin/products?q=${encodeURIComponent(target.name.uk.toUpperCase())}`,
      );
      expect(adminProductListSchema.parse(byName.json()).items.map((item) => item.id)).toEqual([
        target.id,
      ]);
      const names = { en: `Washed linen ${target.slug}`, ru: `Лён мягкий ${target.slug}` };
      await call('PATCH', `/admin/products/${target.id}`, {
        version: 1,
        name: { ...target.name, ...names },
      });
      for (const name of Object.values(names)) {
        const found = await call(
          'GET',
          `/admin/products?q=${encodeURIComponent(name.toLowerCase())}`,
        );
        expect(adminProductListSchema.parse(found.json()).items.map((item) => item.id)).toEqual([
          target.id,
        ]);
      }
      const sku = target.variants[0]?.sku ?? '';
      const bySku = await call('GET', `/admin/products?q=${sku.toLowerCase()}`);
      expect(adminProductListSchema.parse(bySku.json()).items.map((item) => item.id)).toEqual([
        target.id,
      ]);
      const active = await call('GET', `/admin/products?status=active&categoryId=${listCategory}`);
      expect(adminProductListSchema.parse(active.json()).items).toEqual([]);
    });

    it('finds the products without a name in a language (#775)', async () => {
      const listCategory = await newCategory();
      const named = async (translations: object) => {
        const name = { uk: unique('Льон'), ...translations };
        return (await created({ categoryId: listCategory, name })).id;
      };
      const none = await named({});
      const english = await named({ en: 'Linen' });
      const both = await named({ en: 'Linen', ru: 'Лён' });
      const found = async (query: string) =>
        adminProductListSchema
          .parse((await call('GET', `/admin/products?categoryId=${listCategory}${query}`)).json())
          .items.map((item) => item.id);
      expect(await found('')).toEqual([both, english, none]);
      expect(await found('&untranslated=ru')).toEqual([english, none]);
      expect(await found('&untranslated=en')).toEqual([none]);
      expect((await call('GET', '/admin/products?untranslated=uk')).statusCode).toBe(400);
    });

    it('finds the products of every category below, but not of deleted ones (#454)', async () => {
      const top = await newCategory();
      const child = async (parentId: string) =>
        adminCategorySchema.parse(
          (
            await call('POST', '/admin/categories', { name: { uk: unique('Під') }, parentId })
          ).json(),
        ).id;
      const middle = await child(top);
      const bottom = await child(middle);
      const deep = await created({ categoryId: bottom });
      const own = await created({ categoryId: top });
      await created();
      const found = async (id: string) =>
        adminProductListSchema
          .parse((await call('GET', `/admin/products?categoryId=${id}`)).json())
          .items.map((item) => item.id);
      expect(await found(top)).toEqual([own.id, deep.id]);
      expect(await found(middle)).toEqual([deep.id]);
      expect(await found(randomUUID())).toEqual([]);
    });

    it('shows the first photo, the prices as entered and what is left to sell (#454)', async () => {
      const listCategory = await newCategory();
      const fabric = await created({
        categoryId: listCategory,
        variants: [30_000, 25_050].map((amount, index) => ({
          measure: 'length',
          sku: unique('FAB'),
          pricePerMetre: { amount, currency: 'UAH' },
          minQuantity: 5,
          attributes: { color: String(index) },
        })),
      });
      const piece = await created({ categoryId: listCategory });
      const setStock = (index: number, onHand: number) =>
        app.inject({
          method: 'PUT',
          url: `/admin/variants/${fabric.variants[index]?.id ?? ''}/stock`,
          headers: bearer(),
          payload: {
            available: onHand,
            version: 1,
            reason: 'received',
          },
        });
      expect((await setStock(0, 453)).statusCode).toBe(200);
      // 40 cm are left of the second, and its smallest cut is 50.
      expect((await setStock(1, 4)).statusCode).toBe(200);
      await database.db.insert(productImages).values([
        { productId: fabric.id, s3Key: `products/${fabric.id}/second.webp`, sortOrder: 1 },
        { productId: fabric.id, s3Key: `products/${fabric.id}/first.webp`, sortOrder: 0 },
      ]);
      const list = adminProductListSchema.parse(
        (await call('GET', `/admin/products?categoryId=${listCategory}`)).json(),
      );
      const uah = (amount: number) => ({ amount, currency: 'UAH' });
      expect(list.items).toMatchObject([
        {
          id: piece.id,
          imageUrl: null,
          measure: 'piece',
          price: { from: uah(12_500), to: uah(12_500) },
          stock: { available: 0, soldOutVariants: 1 },
        },
        {
          id: fabric.id,
          imageUrl: expect.stringMatching(/\/first\.webp$/) as string,
          measure: 'length',
          price: { from: uah(25_050), to: uah(30_000) },
          stock: { available: 457, soldOutVariants: 1 },
        },
      ]);
    });
  });

  describe('PATCH and DELETE /admin/products/{id}', () => {
    it('edits fields, bumps the version and audits only what changed', async () => {
      const product = await created();
      const response = await call('PATCH', `/admin/products/${product.id}`, {
        version: 1,
        status: 'active',
        name: product.name,
      });
      expect(adminProductSchema.parse(response.json())).toMatchObject({
        status: 'active',
        version: 2,
      });
      const [, updated] = await database.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.entityId, product.id));
      expect(Object.keys(updated?.changes ?? {})).toEqual(['status']);
      const stale = await call('PATCH', `/admin/products/${product.id}`, {
        version: 1,
        status: 'archived',
      });
      expect(code(stale)).toBe('stale_version');
    });

    it('saves and clears the search fields, and audits only what changed (#630)', async () => {
      const texts = {
        seoTitle: { uk: 'Льон для сукні', en: 'Linen for a dress' },
        seoDescription: { uk: 'М’який льон.' },
      };
      const product = await created(texts);
      expect(product).toMatchObject(texts);
      const response = await call('PATCH', `/admin/products/${product.id}`, {
        version: 1,
        ...texts,
        seoTitle: null,
      });
      expect(adminProductSchema.parse(response.json())).toMatchObject({ ...texts, seoTitle: null });
      const entries = await database.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.entityId, product.id));
      expect(entries.find((entry) => entry.action === 'product.created')?.changes).toMatchObject({
        seoTitle: { from: null, to: texts.seoTitle },
      });
      expect(entries.find((entry) => entry.action === 'product.updated')?.changes).toEqual({
        seoTitle: { from: texts.seoTitle, to: null },
      });
    });

    it('treats an edit that changes nothing as a no-op, writing no audit entry', async () => {
      const product = await created();
      const before = await auditActions(product.id);
      const response = await call('PATCH', `/admin/products/${product.id}`, {
        version: 1,
        status: 'draft',
      });
      expect(adminProductSchema.parse(response.json()).version).toBe(1);
      expect(await auditActions(product.id)).toEqual(before);
    });

    it('answers 409 slug_taken when an edit takes a used slug (#109)', async () => {
      const first = await created();
      const second = await created();
      const response = await call('PATCH', `/admin/products/${second.id}`, {
        version: 1,
        slug: first.slug,
      });
      expect(response.statusCode).toBe(409);
      expect(code(response)).toBe('slug_taken');
    });

    it('lists no deleted products, and counts only live variants (#109)', async () => {
      const kept = await created({ variants: [variant({ size: 'S' }), variant({ size: 'M' })] });
      const gone = await created();
      await call('DELETE', `/admin/products/${gone.id}?version=1`);
      await call('DELETE', `/admin/variants/${kept.variants[0]?.id ?? ''}?version=1`);
      const list = adminProductListSchema.parse(
        (await call('GET', `/admin/products?categoryId=${categoryId}&limit=100`)).json(),
      );
      const ids = list.items.map((item) => item.id);
      expect(ids).not.toContain(gone.id);
      expect(list.items.find((item) => item.id === kept.id)?.variantCount).toBe(1);
    });

    it('moves a product only to an existing category', async () => {
      const product = await created();
      const unknown = await call('PATCH', `/admin/products/${product.id}`, {
        version: 1,
        categoryId: randomUUID(),
      });
      expect(unknown.statusCode).toBe(400);
      const target = await newCategory();
      const moved = await call('PATCH', `/admin/products/${product.id}`, {
        version: 1,
        categoryId: target,
      });
      expect(adminProductSchema.parse(moved.json()).categoryId).toBe(target);
    });

    it('soft-deletes the product with its variants', async () => {
      const product = await created({ variants: [variant({ size: 'S' }), variant({ size: 'M' })] });
      expect(code(await call('DELETE', `/admin/products/${product.id}?version=9`))).toBe(
        'stale_version',
      );
      expect((await call('DELETE', `/admin/products/${product.id}?version=1`)).statusCode).toBe(
        204,
      );
      expect((await call('GET', `/admin/products/${product.id}`)).statusCode).toBe(404);
      const rows = await database.db
        .select()
        .from(productVariants)
        .where(eq(productVariants.productId, product.id));
      expect(rows.every((row) => row.deletedAt !== null)).toBe(true);
      expect(await auditActions(product.id)).toContain('product.deleted');
      // Each variant's deletion is recorded too (#111).
      for (const row of rows) {
        expect(await auditActions(row.id)).toEqual(['variant.created', 'variant.deleted']);
      }
    });
  });

  describe('variants', () => {
    it('adds a variant without changing the product version', async () => {
      const product = await created();
      const response = await call(
        'POST',
        `/admin/products/${product.id}/variants`,
        variant({ size: 'L' }),
      );
      expect(response.statusCode).toBe(201);
      expect(adminVariantSchema.parse(response.json())).toMatchObject({
        productId: product.id,
        version: 1,
      });
      const after = adminProductSchema.parse(
        (await call('GET', `/admin/products/${product.id}`)).json(),
      );
      expect(after.version).toBe(1);
      expect(after.variants).toHaveLength(2);
    });

    it('refuses a variant with the attributes of another, and a taken SKU', async () => {
      const product = await created();
      const same = await call(
        'POST',
        `/admin/products/${product.id}/variants`,
        variant({ size: 'M' }),
      );
      expect(code(same)).toBe('duplicate_variant');
      const sku = product.variants[0]?.sku ?? '';
      const taken = await call('POST', `/admin/products/${product.id}/variants`, {
        ...variant({ size: 'XL' }),
        sku,
      });
      expect(code(taken)).toBe('sku_taken');
    });

    it('edits a variant with optimistic concurrency and keeps attribute sets distinct', async () => {
      const product = await created({ variants: [variant({ size: 'S' }), variant({ size: 'M' })] });
      const [small, medium] = product.variants;
      if (small === undefined || medium === undefined) throw new Error('No variants');

      const priced = await call('PATCH', `/admin/variants/${small.id}`, {
        version: 1,
        price: { amount: 9_900, currency: 'UAH' },
      });
      expect(adminVariantSchema.parse(priced.json())).toMatchObject({
        price: { amount: 9_900, currency: 'UAH' },
        version: 2,
      });
      expect(
        code(await call('PATCH', `/admin/variants/${small.id}`, { version: 1, sku: unique('S') })),
      ).toBe('stale_version');
      const clash = await call('PATCH', `/admin/variants/${small.id}`, {
        version: 2,
        attributes: { size: 'M' },
      });
      expect(code(clash)).toBe('duplicate_variant');
      const noop = await call('PATCH', `/admin/variants/${medium.id}`, {
        version: 1,
        attributes: { size: 'M' },
      });
      expect(adminVariantSchema.parse(noop.json()).version).toBe(1);
    });

    it('audits a variant edit with the changed fields, and refuses a stale delete (#109)', async () => {
      const product = await created();
      const only = product.variants[0];
      if (only === undefined) throw new Error('No variant');
      const sku = unique('EDITED');
      expect(
        (await call('PATCH', `/admin/variants/${only.id}`, { version: 1, sku })).statusCode,
      ).toBe(200);
      const [entry] = await database.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.action, 'variant.updated'))
        .orderBy(auditLog.createdAt)
        .then((rows) => rows.filter((row) => row.entityId === only.id));
      expect(entry?.changes).toEqual({ sku: { from: only.sku, to: sku } });
      expect(code(await call('DELETE', `/admin/variants/${only.id}?version=1`))).toBe(
        'stale_version',
      );

      // An edit that changes nothing writes no audit entry.
      const before = await auditActions(only.id);
      const noop = await call('PATCH', `/admin/variants/${only.id}`, { version: 2, sku });
      expect(adminVariantSchema.parse(noop.json()).version).toBe(2);
      expect(await auditActions(only.id)).toEqual(before);
    });

    it('answers 409 sku_taken when an edit takes a used SKU (#109)', async () => {
      const first = await created();
      const second = await created();
      const response = await call('PATCH', `/admin/variants/${second.variants[0]?.id ?? ''}`, {
        version: 1,
        sku: first.variants[0]?.sku,
      });
      expect(response.statusCode).toBe(409);
      expect(code(response)).toBe('sku_taken');
    });

    it('lets only one of two simultaneous deletes take a product to no variants (#109)', async () => {
      const product = await created({ variants: [variant({ size: 'S' }), variant({ size: 'M' })] });
      const other = await database.pool.connect();
      try {
        // Both deletes wait for the product row, so they run one after the other; without
        // the product lock each would see the other variant still live and both would win.
        await other.query('BEGIN');
        await other.query('SELECT id FROM products WHERE id = $1 FOR NO KEY UPDATE', [product.id]);
        const deletes = product.variants.map((item) =>
          call('DELETE', `/admin/variants/${item.id}?version=1`),
        );
        await waitForLockWait(database.pool, 2);
        await other.query('COMMIT');
        const statuses = (await Promise.all(deletes)).map((response) => response.statusCode);
        expect(statuses.toSorted()).toEqual([204, 409]);
      } finally {
        await other.query('ROLLBACK');
        other.release();
      }
      const after = adminProductSchema.parse(
        (await call('GET', `/admin/products/${product.id}`)).json(),
      );
      expect(after.variants).toHaveLength(1);
    });

    it("deletes a variant, but never a product's last one", async () => {
      const product = await created({ variants: [variant({ size: 'S' }), variant({ size: 'M' })] });
      const [small, medium] = product.variants;
      if (small === undefined || medium === undefined) throw new Error('No variants');
      expect((await call('DELETE', `/admin/variants/${small.id}?version=1`)).statusCode).toBe(204);
      expect(code(await call('DELETE', `/admin/variants/${medium.id}?version=1`))).toBe(
        'last_variant',
      );
      expect(await auditActions(small.id)).toEqual(['variant.created', 'variant.deleted']);
    });

    it('answers 404 for variants of a deleted product', async () => {
      const product = await created();
      await call('DELETE', `/admin/products/${product.id}?version=1`);
      const id = product.variants[0]?.id ?? '';
      expect(
        (await call('PATCH', `/admin/variants/${id}`, { version: 2, sku: unique('X') })).statusCode,
      ).toBe(404);
      expect(
        (await call('POST', `/admin/products/${product.id}/variants`, variant())).statusCode,
      ).toBe(404);
    });

    it('lets only one of two concurrent adds with the same attributes win', async () => {
      const productsUnderTest = await Promise.all(Array.from({ length: 10 }, () => created()));
      await Promise.all(
        productsUnderTest.map(async (product) => {
          const responses = await Promise.all([
            call('POST', `/admin/products/${product.id}/variants`, variant({ size: 'L' })),
            call('POST', `/admin/products/${product.id}/variants`, variant({ size: 'L' })),
          ]);
          expect(responses.map((response) => response.statusCode).toSorted()).toEqual([201, 409]);
        }),
      );
    });

    it('waits while another transaction holds the product row, then proceeds', async () => {
      const product = await created();
      const other = await database.pool.connect();
      try {
        // FOR NO KEY UPDATE conflicts with the service's FOR UPDATE, not with the KEY SHARE
        // lock the new variant's foreign key takes: only the service's own lock can wait.
        await other.query('BEGIN');
        await other.query('SELECT id FROM products WHERE id = $1 FOR NO KEY UPDATE', [product.id]);
        const add = call('POST', `/admin/products/${product.id}/variants`, variant({ size: 'L' }));
        // The request is waiting for the lock: Postgres reports it, no sleep needed (#109).
        await waitForLockWait(database.pool);
        await other.query('COMMIT');
        expect((await add).statusCode).toBe(201);
      } finally {
        // A no-op after COMMIT; after a failed assertion it frees the lock (#109).
        await other.query('ROLLBACK');
        other.release();
      }
    });
  });

  describe('fabric sold by length (ADR 0032)', () => {
    function fabric(attributes: Record<string, string> = {}, amount = 24_550) {
      return {
        measure: 'length',
        sku: unique('FAB'),
        pricePerMetre: { amount, currency: 'UAH' },
        attributes,
      };
    }

    it('stores a fabric price per metre as the price per 10 cm, with the default minimum and step', async () => {
      const product = await created({ variants: [fabric({ color: 'lon' })] });
      expect(product.variants[0]).toMatchObject({
        measure: 'length',
        price: { amount: 2455, currency: 'UAH' },
        pricePerMetre: { amount: 24_550, currency: 'UAH' },
        minQuantity: 5,
        quantityStep: 1,
      });
      const [row] = await database.db
        .select()
        .from(productVariants)
        .where(eq(productVariants.id, product.variants[0]?.id ?? ''));
      expect(row).toMatchObject({
        measure: 'length',
        priceAmount: 2455,
        minQuantity: 5,
        quantityStep: 1,
      });
      expect(await auditActions(product.variants[0]?.id ?? '')).toContain('variant.created');
    });

    it('keeps a variant without a measure a piece, as before fabric', async () => {
      const product = await created();
      expect(product.variants[0]).toMatchObject({
        measure: 'piece',
        price: { amount: 12_500, currency: 'UAH' },
        pricePerMetre: null,
        minQuantity: 1,
        quantityStep: 1,
      });
    });

    it('refuses a price per metre that is not a multiple of 10 kopiykas, saving nothing', async () => {
      const name = unique('Тканина');
      const response = await createProduct({ name: { uk: name }, variants: [fabric({}, 24_537)] });
      expect(response.statusCode).toBe(400);
      expect(validationProblemSchema.parse(response.json()).errors).toEqual([
        expect.objectContaining({ pointer: '/variants/0/pricePerMetre/amount' }),
      ]);
      expect(
        (await call('GET', `/admin/products?q=${encodeURIComponent(name)}`)).json(),
      ).toMatchObject({
        items: [],
      });
    });

    it('refuses a product whose variants mix pieces and fabric', async () => {
      const response = await createProduct({
        variants: [fabric({ color: 'a' }), variant({ size: 'S' })],
      });
      expect(response.statusCode).toBe(400);
      expect(validationProblemSchema.parse(response.json()).errors).toEqual([
        expect.objectContaining({ pointer: '/variants/1/measure', code: 'mixed_measures' }),
      ]);
    });

    it("adds only variants of the product's own measure", async () => {
      const cloth = await created({ variants: [fabric({ color: 'a' })] });
      const piece = await call(
        'POST',
        `/admin/products/${cloth.id}/variants`,
        variant({ size: 'S' }),
      );
      expect(piece.statusCode).toBe(409);
      expect(code(piece)).toBe('measure_mismatch');
      const more = await call(
        'POST',
        `/admin/products/${cloth.id}/variants`,
        fabric({ color: 'b' }),
      );
      expect(more.statusCode).toBe(201);

      const shirt = await created();
      const length = await call('POST', `/admin/products/${shirt.id}/variants`, fabric());
      expect(code(length)).toBe('measure_mismatch');
    });

    it('refuses a minimum that is not a multiple of the step, saving nothing (#425 N9)', async () => {
      const off = [expect.objectContaining({ pointer: '/variants/0/minQuantity', code: 'custom' })];
      const refused = await createProduct({
        variants: [{ ...fabric(), minQuantity: 5, quantityStep: 3 }],
      });
      expect(refused.statusCode).toBe(400);
      expect(validationProblemSchema.parse(refused.json()).errors).toEqual(off);
      // The default minimum (0.5 m) has to fit the step too.
      const defaulted = await createProduct({ variants: [{ ...fabric(), quantityStep: 3 }] });
      expect(validationProblemSchema.parse(defaulted.json()).errors).toEqual(off);

      const cloth = await created({ variants: [fabric({ color: 'a' })] });
      const added = await call('POST', `/admin/products/${cloth.id}/variants`, {
        ...fabric({ color: 'b' }),
        minQuantity: 5,
        quantityStep: 3,
      });
      expect(added.statusCode).toBe(400);

      // Saved now: minimum 5, step 1. Both sent, or one against the other as stored.
      const id = cloth.variants[0]?.id ?? '';
      for (const change of [{ minQuantity: 5, quantityStep: 3 }, { quantityStep: 3 }]) {
        const response = await call('PATCH', `/admin/variants/${id}`, { version: 1, ...change });
        expect(response.statusCode).toBe(400);
        expect(validationProblemSchema.parse(response.json()).errors).toEqual([
          expect.objectContaining({ in: 'body', pointer: '/minQuantity', code: 'custom' }),
        ]);
      }
      const fine = await call('PATCH', `/admin/variants/${id}`, {
        version: 1,
        minQuantity: 6,
        quantityStep: 3,
      });
      expect(fine.statusCode).toBe(200);
      const alone = await call('PATCH', `/admin/variants/${id}`, { version: 2, minQuantity: 7 });
      expect(alone.statusCode).toBe(400);
    });

    it('lets staff change and correct a fabric saved before that rule', async () => {
      const cloth = await created({ variants: [fabric()] });
      const id = cloth.variants[0]?.id ?? '';
      await database.db
        .update(productVariants)
        .set({ minQuantity: 5, quantityStep: 3 })
        .where(eq(productVariants.id, id));

      // What is not about its cuts can be changed as it is.
      const priced = await call('PATCH', `/admin/variants/${id}`, {
        version: 1,
        pricePerMetre: { amount: 30_000, currency: 'UAH' },
      });
      expect(priced.statusCode).toBe(200);
      const corrected = await call('PATCH', `/admin/variants/${id}`, {
        version: 2,
        minQuantity: 6,
      });
      expect(adminVariantSchema.parse(corrected.json())).toMatchObject({
        minQuantity: 6,
        quantityStep: 3,
      });
    });

    it("edits a fabric's price per metre, minimum and step, and refuses the other measure's fields", async () => {
      const cloth = await created({ variants: [fabric()] });
      const id = cloth.variants[0]?.id ?? '';
      const edited = await call('PATCH', `/admin/variants/${id}`, {
        version: 1,
        pricePerMetre: { amount: 30_000, currency: 'UAH' },
        minQuantity: 10,
        quantityStep: 2,
      });
      expect(edited.statusCode).toBe(200);
      expect(adminVariantSchema.parse(edited.json())).toMatchObject({
        price: { amount: 3000, currency: 'UAH' },
        pricePerMetre: { amount: 30_000, currency: 'UAH' },
        minQuantity: 10,
        quantityStep: 2,
        version: 2,
      });

      const perPiece = await call('PATCH', `/admin/variants/${id}`, {
        version: 2,
        price: { amount: 100, currency: 'UAH' },
      });
      expect(validationProblemSchema.parse(perPiece.json()).errors[0]?.code).toBe(
        'use_price_per_metre',
      );

      const shirt = await created();
      const minimum = await call('PATCH', `/admin/variants/${shirt.variants[0]?.id ?? ''}`, {
        version: 1,
        minQuantity: 2,
      });
      expect(validationProblemSchema.parse(minimum.json()).errors[0]?.code).toBe(
        'not_sold_by_length',
      );
    });
  });

  describe('details and colours (ADR 0033)', () => {
    function fabric(attributes: Record<string, string>, extra: Record<string, unknown> = {}) {
      return {
        measure: 'length',
        sku: unique('FAB'),
        pricePerMetre: { amount: 24_550, currency: 'UAH' },
        attributes,
        ...extra,
      };
    }
    const linen = {
      composition: [
        { fibre: 'cotton', percent: 45 },
        { fibre: 'linen', percent: 55 },
      ],
      widthCm: 150,
      densityGsm: 170,
      pattern: 'stripes',
      care: { uk: 'Прати при 30 °C', en: 'Wash at 30 °C' },
    };

    it('creates fabric with its details, largest share first, and colours per variant', async () => {
      const product = await created({
        details: linen,
        variants: [
          fabric(
            { color: 'синя смужка' },
            { colorFamilies: ['blue', 'white'], swatchHex: '#2F4F7A' },
          ),
          fabric({ color: 'сіра' }),
        ],
      });
      expect(product.details).toEqual({
        composition: [
          { fibre: 'linen', percent: 55 },
          { fibre: 'cotton', percent: 45 },
        ],
        fibreGroup: 'mixed',
        widthCm: 150,
        densityGsm: 170,
        pattern: 'stripes',
        care: { uk: 'Прати при 30 °C', en: 'Wash at 30 °C' },
        extra: [],
      });
      expect(product.variants.map((item) => [item.colorFamilies, item.swatchHex])).toEqual([
        [['blue', 'white'], '#2f4f7a'],
        [[], null],
      ]);
      const [row] = await database.db
        .select()
        .from(productDetails)
        .where(eq(productDetails.productId, product.id));
      expect(row).toMatchObject({ fibreGroup: 'mixed', widthCm: 150 });
      const [audit] = await database.db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.entityId, product.id), eq(auditLog.action, 'product.created')));
      expect(audit?.changes).toMatchObject({ details: { from: null, to: { widthCm: 150 } } });
    });

    it('groups a fabric under its main fibre from 80%', async () => {
      const product = await created({
        details: {
          composition: [
            { fibre: 'elastane', percent: 5 },
            { fibre: 'cotton', percent: 95 },
          ],
        },
        variants: [fabric({})],
      });
      expect(product.details).toMatchObject({ fibreGroup: 'cotton', widthCm: null, care: null });
    });

    it('gives pieces a composition, pattern, care and colours, but no width or density', async () => {
      const piece = await created({
        details: { composition: [{ fibre: 'cotton', percent: 100 }], pattern: 'plain' },
        variants: [{ ...variant({ size: 'M' }), colorFamilies: ['black'] }],
      });
      expect(piece.details).toMatchObject({ fibreGroup: 'cotton', pattern: 'plain' });
      expect(piece.variants[0]?.colorFamilies).toEqual(['black']);

      const name = unique('Футболка');
      const refused = await createProduct({
        name: { uk: name },
        details: { widthCm: 150, densityGsm: 180 },
      });
      expect(refused.statusCode).toBe(400);
      expect(validationProblemSchema.parse(refused.json()).errors).toEqual([
        expect.objectContaining({ pointer: '/details/widthCm', code: 'not_sold_by_length' }),
        expect.objectContaining({ pointer: '/details/densityGsm', code: 'not_sold_by_length' }),
      ]);
      expect(
        (await call('GET', `/admin/products?q=${encodeURIComponent(name)}`)).json(),
      ).toMatchObject({ items: [] });

      const edit = await call('PATCH', `/admin/products/${piece.id}`, {
        version: piece.version,
        details: { widthCm: 150 },
      });
      expect(edit.statusCode).toBe(400);
      expect(validationProblemSchema.parse(edit.json()).errors).toEqual([
        expect.objectContaining({ pointer: '/details/widthCm', code: 'not_sold_by_length' }),
      ]);
    });

    it('prices a fabric’s samples, for staff and on the product page (ADR 0034)', async () => {
      const price = { amount: 2_500, currency: 'UAH' };
      const product = await created({
        status: 'active',
        samplePrice: price,
        variants: [fabric({})],
      });
      expect(product.samplePrice).toEqual(price);
      const page = async () =>
        productDetailSchema.parse(
          (await app.inject({ method: 'GET', url: `/store/products/${product.slug}` })).json(),
        ).samplePrice;
      expect(await page()).toEqual(price);

      const removed = await call('PATCH', `/admin/products/${product.id}`, {
        version: product.version,
        samplePrice: null,
      });
      expect(removed.statusCode).toBe(200);
      expect(adminProductSchema.parse(removed.json())).toMatchObject({
        samplePrice: null,
        version: product.version + 1,
      });
      expect(await page()).toBeNull();
      const audits = await database.db
        .select({ changes: auditLog.changes })
        .from(auditLog)
        .where(eq(auditLog.entityId, product.id));
      expect(audits.map((audit) => audit.changes)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ samplePrice: { from: null, to: price } }),
          { samplePrice: { from: price, to: null } },
        ]),
      );
    });

    it('refuses a sample price of zero, or on a product sold by the piece', async () => {
      const zero = await createProduct({
        samplePrice: { amount: 0, currency: 'UAH' },
        variants: [fabric({})],
      });
      expect(zero.statusCode).toBe(400);
      const samplePrice = { amount: 2_500, currency: 'UAH' };
      const piece = await created();
      expect(piece.samplePrice).toBeNull();
      for (const response of [
        await createProduct({ samplePrice }),
        await call('PATCH', `/admin/products/${piece.id}`, { version: piece.version, samplePrice }),
      ]) {
        expect(response.statusCode).toBe(400);
        expect(validationProblemSchema.parse(response.json()).errors).toEqual([
          expect.objectContaining({ pointer: '/samplePrice', code: 'not_sold_by_length' }),
        ]);
      }
    });

    it('refuses a composition that does not add up to 100%, at its pointer', async () => {
      const response = await createProduct({
        details: { composition: [{ fibre: 'cotton', percent: 90 }] },
      });
      expect(response.statusCode).toBe(400);
      expect(validationProblemSchema.parse(response.json()).errors).toEqual([
        expect.objectContaining({ pointer: '/details/composition' }),
      ]);
    });

    it('replaces the details whole, records the change, and removes them with null', async () => {
      const product = await created({ details: linen, variants: [fabric({})] });

      const same = await call('PATCH', `/admin/products/${product.id}`, {
        version: product.version,
        details: linen,
      });
      expect(adminProductSchema.parse(same.json()).version).toBe(product.version);

      const changed = adminProductSchema.parse(
        (
          await call('PATCH', `/admin/products/${product.id}`, {
            version: product.version,
            details: { widthCm: 140 },
          })
        ).json(),
      );
      expect(changed.version).toBe(product.version + 1);
      expect(changed.details).toEqual({
        composition: [],
        fibreGroup: null,
        widthCm: 140,
        densityGsm: null,
        pattern: null,
        care: null,
        extra: [],
      });
      expect(await auditActions(product.id)).toContain('product.updated');

      const removed = adminProductSchema.parse(
        (
          await call('PATCH', `/admin/products/${product.id}`, {
            version: changed.version,
            details: null,
          })
        ).json(),
      );
      expect(removed.details).toBeNull();
      expect(
        await database.db
          .select()
          .from(productDetails)
          .where(eq(productDetails.productId, product.id)),
      ).toEqual([]);
    });

    it('keeps extra spec rows in order, records them, and shows them in the store (#385)', async () => {
      const extra = [
        { label: { uk: 'Плетіння', en: 'Weave' }, value: { uk: 'Полотняне', en: 'Plain' } },
        { label: { uk: 'Усадка' }, value: { uk: 'До 3%' } },
      ];
      const product = await created({
        status: 'active',
        details: { ...linen, extra },
        variants: [fabric({})],
      });
      expect(product.details?.extra).toEqual(extra);
      const [audit] = await database.db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.entityId, product.id), eq(auditLog.action, 'product.created')));
      expect(audit?.changes).toMatchObject({ details: { to: { extra } } });

      const page = (locale: string) =>
        app.inject({ method: 'GET', url: `/store/products/${product.slug}?locale=${locale}` });
      expect(productDetailSchema.parse((await page('en')).json()).details?.extra).toEqual([
        { label: 'Weave', value: 'Plain' },
        // No English: the Ukrainian text.
        { label: 'Усадка', value: 'До 3%' },
      ]);

      // Only extra rows still make details; more than 20 are refused.
      const onlyExtra = await created({ details: { extra }, variants: [fabric({})] });
      expect(onlyExtra.details?.extra).toHaveLength(2);
      const tooMany = await createProduct({ details: { extra: Array(21).fill(extra[1]) } });
      expect(tooMany.statusCode).toBe(400);
    });

    it("lets only staff change a product's details", async () => {
      const product = await created({ details: linen, variants: [fabric({})] });
      const response = await app.inject({
        method: 'PATCH',
        url: `/admin/products/${product.id}`,
        headers: bearer(await tokenFor('customer')),
        payload: { version: product.version, details: null },
      });
      expect(response.statusCode).toBe(403);
      const after = adminProductSchema.parse(
        (await call('GET', `/admin/products/${product.id}`)).json(),
      );
      expect(after.details).toEqual(product.details);
    });

    it("sets and clears a variant's colour", async () => {
      const product = await created({ variants: [fabric({ color: 'синій' })] });
      const target = product.variants[0];
      if (target === undefined) throw new Error('No variant');
      const set = adminVariantSchema.parse(
        (
          await call('PATCH', `/admin/variants/${target.id}`, {
            version: target.version,
            colorFamilies: ['blue'],
            swatchHex: '#26324A',
          })
        ).json(),
      );
      expect([set.colorFamilies, set.swatchHex, set.version]).toEqual([['blue'], '#26324a', 2]);
      const cleared = adminVariantSchema.parse(
        (
          await call('PATCH', `/admin/variants/${target.id}`, {
            version: set.version,
            swatchHex: null,
          })
        ).json(),
      );
      expect([cleared.colorFamilies, cleared.swatchHex]).toEqual([['blue'], null]);
      const tooMany = await call('PATCH', `/admin/variants/${target.id}`, {
        version: cleared.version,
        colorFamilies: ['blue', 'white', 'red'],
      });
      expect(tooMany.statusCode).toBe(400);
    });

    it('shows the details and colours on the store product page, care in its language', async () => {
      const product = await created({
        status: 'active',
        details: linen,
        variants: [fabric({ color: 'синій' }, { colorFamilies: ['blue'], swatchHex: '#26324a' })],
      });
      const page = (locale: string) =>
        app.inject({ method: 'GET', url: `/store/products/${product.slug}?locale=${locale}` });
      const uk = productDetailSchema.parse((await page('uk')).json());
      expect(uk.details).toMatchObject({ fibreGroup: 'mixed', care: 'Прати при 30 °C' });
      expect(uk.variants[0]).toMatchObject({ colorFamilies: ['blue'], swatchHex: '#26324a' });
      expect(productDetailSchema.parse((await page('en')).json()).details?.care).toBe(
        'Wash at 30 °C',
      );
      const plain = await created({ status: 'active' });
      const without = await app.inject({ method: 'GET', url: `/store/products/${plain.slug}` });
      expect(productDetailSchema.parse(without.json()).details).toBeNull();
    });
  });
});
