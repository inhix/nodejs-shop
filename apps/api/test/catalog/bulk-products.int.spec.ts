import { randomUUID } from 'node:crypto';

import { Logger } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  adminCategorySchema,
  adminProductSchema,
  bulkProductPreviewSchema,
  bulkProductResponseSchema,
  MAX_BULK_PRODUCTS,
  problemDetailsSchema,
  sessionSchema,
  validationProblemSchema,
} from '@shop/contracts';
import type { AdminProduct, BulkProductPreview, BulkProductResult, Role } from '@shop/contracts';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { productImages, products, productVariants } from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { auditLog } from '../../src/platform/audit/audit.schema.js';
import { outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { pastSecondFactor } from '../support/second-factor.js';

const PASSWORD = 'correct horse battery staple';
const PREVIEW = '/admin/products/bulk/preview';
const SAVE = '/admin/products/bulk';

const uah = (amount: number) => ({ amount, currency: 'UAH' });
const percent = (basisPoints: number) => ({
  field: 'price',
  change: { how: 'percent', basisPoints },
});

describe('bulk editing of products (real Postgres)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let staffToken: string;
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
    const email = `${unique('bulk')}@example.com`;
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
    const { token } = sessionSchema.parse(login.json());
    return role === 'customer' ? token : await pastSecondFactor(database.db, token);
  }

  async function call(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT',
    url: string,
    payload?: Record<string, unknown>,
    token = staffToken,
  ) {
    const headers = { authorization: `Bearer ${token}` };
    return app.inject({ method, url, headers, ...(payload !== undefined && { payload }) });
  }

  async function newCategory(): Promise<string> {
    const response = await call('POST', '/admin/categories', { name: { uk: unique('Категорія') } });
    return adminCategorySchema.parse(response.json()).id;
  }

  async function created(body: Record<string, unknown>): Promise<AdminProduct> {
    const response = await call('POST', '/admin/products', {
      name: { uk: unique('Товар') },
      ...body,
    });
    expect(response.statusCode, response.body).toBe(201);
    return adminProductSchema.parse(response.json());
  }

  const fabric = (categoryId: string, prices: readonly number[], body = {}) =>
    created({
      categoryId,
      variants: prices.map((amount, index) => ({
        measure: 'length',
        sku: unique('FAB'),
        pricePerMetre: uah(amount),
        attributes: { color: String(index) },
      })),
      ...body,
    });

  const piece = (categoryId: string, amount = 12_500) =>
    created({ categoryId, variants: [{ sku: unique('SKU'), price: uah(amount), attributes: {} }] });

  async function product(id: string): Promise<AdminProduct> {
    return adminProductSchema.parse((await call('GET', `/admin/products/${id}`)).json());
  }

  async function preview(products: unknown, change: unknown): Promise<BulkProductPreview['items']> {
    const response = await call('POST', PREVIEW, { products, change });
    expect(response.statusCode, response.body).toBe(200);
    return bulkProductPreviewSchema.parse(response.json()).items;
  }

  async function save(edits: readonly unknown[]): Promise<BulkProductResult[]> {
    const response = await call('POST', SAVE, { products: edits });
    expect(response.statusCode, response.body).toBe(200);
    return bulkProductResponseSchema.parse(response.json()).results;
  }

  /** What the admin sends after a preview. */
  const edits = (items: BulkProductPreview['items']) =>
    items.map(({ productId, version, after, variants }) => ({
      productId,
      version,
      ...after,
      variants: variants.map((v) => ({ id: v.id, version: v.version, price: v.after })),
    }));

  /** What it sends to take that back. */
  const undo = (items: BulkProductPreview['items'], results: readonly BulkProductResult[]) =>
    items.map(({ productId, before, variants }, index) => ({
      productId,
      version: results[index]?.version,
      ...before,
      variants: variants.map((v, place) => ({
        id: v.id,
        version: results[index]?.variants[place]?.version,
        price: v.before,
      })),
    }));

  const prices = async (id: string) =>
    (await product(id)).variants.map((v) => (v.pricePerMetre ?? v.price).amount);

  it('raises every price of the chosen products by a percent, and takes it back', async () => {
    const category = await newCategory();
    const linen = await fabric(category, [23_900, 30_050]);
    const button = await piece(category, 1_255);
    const items = await preview({ ids: [linen.id, button.id] }, percent(1_000));
    // Newest first, whatever the order of the IDs.
    expect(items).toMatchObject([
      {
        productId: button.id,
        measure: 'piece',
        name: button.name,
        problem: null,
        variants: [{ sku: button.variants[0]?.sku, before: uah(1_255), after: uah(1_400) }],
      },
      {
        productId: linen.id,
        measure: 'length',
        variants: [
          { before: uah(23_900), after: uah(26_300) },
          { before: uah(30_050), after: uah(33_100) },
        ],
      },
    ]);
    // The preview saves nothing.
    expect(await prices(linen.id)).toEqual([23_900, 30_050]);

    const results = await save(edits(items));
    expect(results).toMatchObject([
      { productId: button.id, outcome: 'changed', version: 1, variants: [{ version: 2 }] },
      { productId: linen.id, outcome: 'changed', variants: [{ version: 2 }, { version: 2 }] },
    ]);
    expect(await prices(linen.id)).toEqual([26_300, 33_100]);
    expect(await prices(button.id)).toEqual([1_400]);

    // The same request again changes nothing: a lost answer is safe to repeat.
    expect((await save(edits(items))).map(({ outcome }) => outcome)).toEqual([
      'stale_version',
      'stale_version',
    ]);
    expect(await prices(linen.id)).toEqual([26_300, 33_100]);

    // Back to the kopiyka, although new prices are whole hryvnias.
    expect((await save(undo(items, results))).map(({ outcome }) => outcome)).toEqual([
      'changed',
      'changed',
    ]);
    expect(await prices(linen.id)).toEqual([23_900, 30_050]);
    expect(await prices(button.id)).toEqual([1_255]);
  });

  it('logs every change with who made it, and tells the shop once per product', async () => {
    const linen = await fabric(await newCategory(), [20_000, 25_000]);
    await database.db.delete(outboxEvents).where(eq(outboxEvents.aggregateId, linen.id));
    await save(edits(await preview({ ids: [linen.id] }, percent(1_000))));
    const logged = await database.db
      .select()
      .from(auditLog)
      .where(
        and(
          inArray(
            auditLog.entityId,
            linen.variants.map(({ id }) => id),
          ),
          eq(auditLog.action, 'variant.updated'),
        ),
      );
    expect(logged).toHaveLength(2);
    // As stored: per 10 cm.
    expect(logged.map(({ changes }) => changes)).toContainEqual({
      price: { from: uah(2_000), to: uah(2_200) },
    });
    expect(logged.every(({ actorId }) => actorId !== null)).toBe(true);
    const events = await database.db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.aggregateId, linen.id));
    expect(events).toHaveLength(1);
  });

  it('tries once more when the database is busy, and reports that only as a warning', async () => {
    const linen = await fabric(await newCategory(), [20_000]);
    const error = vi.spyOn(Logger.prototype, 'error');
    const warn = vi.spyOn(Logger.prototype, 'warn');
    /** Postgres gives up on the lock in the next `times` tries: a sequence counts them. */
    const busyFor = async (times: number) => {
      await database.db.execute(
        sql.raw(`
        DROP SEQUENCE IF EXISTS tries;
        CREATE SEQUENCE tries;
        CREATE OR REPLACE FUNCTION be_busy() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
        BEGIN
          IF nextval('tries') <= ${String(times)} THEN
            RAISE EXCEPTION 'busy' USING ERRCODE = 'lock_not_available';
          END IF;
          RETURN NEW;
        END $$;
        CREATE OR REPLACE TRIGGER busy BEFORE UPDATE ON product_variants
          FOR EACH ROW EXECUTE FUNCTION be_busy();
      `),
      );
    };
    try {
      await busyFor(2);
      const items = await preview({ ids: [linen.id] }, percent(1_000));
      expect(await save(edits(items))).toMatchObject([{ outcome: 'failed' }]);
      expect(warn).toHaveBeenCalledOnce();
      expect(await prices(linen.id)).toEqual([20_000]);

      await busyFor(1);
      expect(await save(edits(items))).toMatchObject([{ outcome: 'changed' }]);
      expect(await prices(linen.id)).toEqual([22_000]);
      expect(error).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledOnce();
    } finally {
      await database.db.execute(sql.raw('DROP TRIGGER busy ON product_variants'));
      vi.restoreAllMocks();
    }
  });

  it('leaves alone what a colleague changed since the preview, and saves the others', async () => {
    const category = await newCategory();
    const [first, second] = [
      await fabric(category, [10_000, 20_000]),
      await fabric(category, [10_000]),
    ];
    const items = await preview({ ids: [first.id, second.id] }, percent(1_000));
    const last = first.variants[1];
    await call('PATCH', `/admin/variants/${last?.id ?? ''}`, {
      version: 1,
      pricePerMetre: uah(15_000),
    });
    const results = await save(edits(items));
    expect(results).toEqual([
      expect.objectContaining({ productId: second.id, outcome: 'changed' }),
      { productId: first.id, outcome: 'stale_version', version: null, variants: [] },
    ]);
    // Not half of it either: its first variant came before the refused one.
    expect(await prices(first.id)).toEqual([10_000, 15_000]);
    expect(await prices(second.id)).toEqual([11_000]);
  });

  it('puts all that the filter finds on sale, with a word about what is missing', async () => {
    const category = await newCategory();
    const bare = await piece(category);
    const ready = await piece(category);
    const already = await piece(category);
    await call('PATCH', `/admin/products/${already.id}`, { version: 1, status: 'active' });
    await call('PUT', `/admin/variants/${ready.variants[0]?.id ?? ''}/stock`, {
      available: 5,
      version: 1,
      reason: 'received',
    });
    await database.db
      .insert(productImages)
      .values({ productId: ready.id, s3Key: `products/${ready.id}/a.webp`, sortOrder: 0 });
    await piece(await newCategory());
    const change = { field: 'status', status: 'active' };
    const items = await preview({ filter: { categoryId: category } }, change);
    expect(items).toMatchObject([
      { productId: already.id, problem: 'unchanged', after: {}, warnings: [] },
      {
        productId: ready.id,
        before: { status: 'draft' },
        after: { status: 'active' },
        warnings: [],
      },
      { productId: bare.id, problem: null, warnings: ['no_photo', 'no_stock'] },
    ]);
    const found = items.filter(({ problem }) => problem === null);
    const results = await save(edits(found));
    expect(results.map(({ outcome, version }) => [outcome, version])).toEqual([
      ['changed', 2],
      ['changed', 2],
    ]);
    expect((await product(bare.id)).status).toBe('active');
    await save(undo(found, results));
    expect((await product(bare.id)).status).toBe('draft');
    // The filter by status and by text is the list's own.
    expect(
      await preview({ filter: { q: bare.variants[0]?.sku, status: 'draft' } }, change),
    ).toHaveLength(1);
    expect(
      await preview({ filter: { q: bare.variants[0]?.sku, status: 'archived' } }, change),
    ).toEqual([]);
    // So is the one by a missing name (#775): a translated product is left alone.
    await call('PATCH', `/admin/products/${bare.id}`, {
      version: (await product(bare.id)).version,
      name: { ...bare.name, ru: 'Без фото' },
    });
    const untranslated = { categoryId: category, untranslated: 'ru' };
    const left = await preview({ filter: untranslated }, change);
    expect(left.map(({ productId }) => productId)).toEqual([already.id, ready.id]);
  });

  it('moves products to a category, unless it was deleted', async () => {
    const [from, to, gone] = [await newCategory(), await newCategory(), await newCategory()];
    const moved = await piece(from);
    const items = await preview({ ids: [moved.id] }, { field: 'category', categoryId: to });
    expect(items).toMatchObject([{ before: { categoryId: from }, after: { categoryId: to } }]);
    await save(edits(items));
    expect((await product(moved.id)).categoryId).toBe(to);

    const toGone = { field: 'category', categoryId: gone };
    const planned = await preview({ ids: [moved.id] }, toGone);
    expect((await call('DELETE', `/admin/categories/${gone}?version=1`)).statusCode).toBe(204);
    expect(await save(edits(planned))).toMatchObject([{ outcome: 'unknown_category' }]);
    const refused = await call('POST', PREVIEW, { products: { ids: [moved.id] }, change: toGone });
    expect(refused.statusCode).toBe(400);
    expect(validationProblemSchema.parse(refused.json()).errors).toMatchObject([
      { pointer: '/change/categoryId', code: 'unknown_category' },
    ]);
  });

  it('changes, sets and removes sample prices, of fabric only', async () => {
    const category = await newCategory();
    const button = await piece(category);
    const without = await fabric(category, [20_000]);
    const sampled = await fabric(category, [20_000], { samplePrice: uah(2_000) });
    const chosen = { ids: [button.id, without.id, sampled.id] };
    const sample = (change: unknown) => ({ field: 'samplePrice', change });

    const raised = await preview(chosen, sample({ how: 'amount', amount: 500 }));
    expect(raised).toMatchObject([
      {
        productId: sampled.id,
        before: { samplePrice: uah(2_000) },
        after: { samplePrice: uah(2_500) },
      },
      { productId: without.id, before: { samplePrice: null }, problem: 'no_sample_price' },
      { productId: button.id, problem: 'not_sold_by_length' },
    ]);
    const set = await preview(chosen, sample({ how: 'fixed', amount: 3_000 }));
    expect(set.map(({ problem }) => problem)).toEqual([null, null, 'not_sold_by_length']);
    const results = await save(edits(set.slice(0, 2)));
    expect((await product(without.id)).samplePrice).toEqual(uah(3_000));
    await save(undo(set.slice(0, 2), results));
    expect((await product(without.id)).samplePrice).toBeNull();
    expect((await product(sampled.id)).samplePrice).toEqual(uah(2_000));

    const removed = await preview(chosen, sample(null));
    expect(removed.map(({ problem }) => problem)).toEqual([
      null,
      'unchanged',
      'not_sold_by_length',
    ]);
    await save(edits(removed.slice(0, 1)));
    expect((await product(sampled.id)).samplePrice).toBeNull();
    // Past the preview, the rules of a single edit still hold.
    expect(
      await save([{ productId: button.id, version: 1, samplePrice: uah(2_000) }]),
    ).toMatchObject([{ outcome: 'invalid' }]);
  });

  it('keeps all prices of a product when one of them would be nothing', async () => {
    const linen = await fabric(await newCategory(), [5_000, 50_000]);
    const change = { field: 'price', change: { how: 'amount', amount: -5_000 } };
    expect(await preview({ ids: [linen.id] }, change)).toMatchObject([
      { problem: 'price_too_low', after: {}, variants: [] },
    ]);
    const same = { field: 'price', change: { how: 'fixed', amount: 5_000 } };
    // Only what changes is listed.
    expect(await preview({ ids: [linen.id] }, same)).toMatchObject([
      { problem: null, variants: [{ id: linen.variants[1]?.id }] },
    ]);
  });

  it('refuses one product without stopping the others: deleted, foreign variant, bad price', async () => {
    const category = await newCategory();
    const [gone, mixed, odd, good] = [
      await piece(category),
      await piece(category),
      await fabric(category, [10_000]),
      await piece(category),
    ];
    await call('DELETE', `/admin/products/${gone.id}?version=1`);
    const priced = (id: string, variant: AdminProduct, amount: number) => ({
      productId: id,
      version: 1,
      variants: [{ id: variant.variants[0]?.id, version: 1, price: uah(amount) }],
    });
    const results = await save([
      priced(gone.id, gone, 9_900),
      // Another product's variant is not this product's.
      priced(mixed.id, good, 9_900),
      // Not a whole number of kopiykas per 10 cm.
      priced(odd.id, odd, 9_905),
      { productId: randomUUID(), version: 1, status: 'active' },
      priced(good.id, good, 12_500),
    ]);
    expect(results.map(({ outcome }) => outcome)).toEqual([
      'not_found',
      'not_found',
      'invalid',
      'not_found',
      'unchanged',
    ]);
    expect(await preview({ ids: [gone.id] }, percent(1_000))).toEqual([]);
    expect(await prices(odd.id)).toEqual([10_000]);
  });

  it('takes at most 200 products by a filter', async () => {
    const category = await newCategory();
    const rows = await database.db
      .insert(products)
      .values(
        Array.from({ length: MAX_BULK_PRODUCTS + 1 }, () => ({
          categoryId: category,
          name: { uk: 'Льон' },
          slug: unique('many'),
        })),
      )
      .returning({ id: products.id });
    await database.db
      .insert(productVariants)
      .values(rows.map(({ id }) => ({ productId: id, sku: unique('MANY'), priceAmount: 10_000 })));
    const body = { products: { filter: { categoryId: category } }, change: percent(1_000) };
    const refused = await call('POST', PREVIEW, body);
    expect(refused.statusCode).toBe(409);
    expect(problemDetailsSchema.parse(refused.json())).toMatchObject({
      code: 'too_many_products',
      limit: MAX_BULK_PRODUCTS,
    });
    await call('DELETE', `/admin/products/${rows[0]?.id ?? ''}?version=1`);
    const items = await preview(body.products, body.change);
    expect(items).toHaveLength(MAX_BULK_PRODUCTS);
    const results = await save(edits(items));
    expect(results.every(({ outcome }) => outcome === 'changed')).toBe(true);
  });

  it.each([
    [PREVIEW, { products: { ids: [] }, change: percent(100) }],
    [PREVIEW, { products: { filter: {} }, change: percent(0) }],
    [PREVIEW, { products: { filter: {} }, change: percent(-10_000) }],
    [PREVIEW, { products: { filter: {} }, change: percent(7.5) }],
    [
      PREVIEW,
      { products: { filter: {} }, change: { field: 'price', change: { how: 'fixed', amount: 0 } } },
    ],
    [
      PREVIEW,
      {
        products: { filter: {} },
        change: { field: 'price', change: { how: 'fixed', amount: 1_005 } },
      },
    ],
    [PREVIEW, { products: { filter: {} }, change: { field: 'price', change: null } }],
    [SAVE, { products: [] }],
    [SAVE, { products: [{ productId: randomUUID(), version: 1 }] }],
    [SAVE, { products: [{ productId: randomUUID(), status: 'active' }] }],
  ])('refuses at %s what makes no sense: %j', async (url, body) => {
    expect((await call('POST', url, body)).statusCode).toBe(400);
  });

  it('refuses the same product twice in one request', async () => {
    const edit = { productId: randomUUID(), version: 1, status: 'active' };
    expect((await call('POST', SAVE, { products: [edit, edit] })).statusCode).toBe(400);
  });

  it('is for those who may edit products', async () => {
    const own = await piece(await newCategory());
    const customer = await tokenFor('customer');
    const change = { field: 'status', status: 'active' };
    for (const [url, body] of [
      [PREVIEW, { products: { ids: [own.id] }, change }],
      [SAVE, { products: [{ productId: own.id, version: 1, status: 'active' }] }],
    ] as const) {
      expect((await call('POST', url, body, customer)).statusCode).toBe(403);
      expect((await app.inject({ method: 'POST', url, payload: body })).statusCode).toBe(401);
    }
    expect((await product(own.id)).status).toBe('draft');
  });
});
