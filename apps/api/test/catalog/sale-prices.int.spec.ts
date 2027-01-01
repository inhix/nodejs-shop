import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  adminCategorySchema,
  adminProductSchema,
  adminVariantSchema,
  bulkProductPreviewSchema,
  bulkProductResponseSchema,
  cartSchema,
  storeCategoryListSchema,
  problemDetailsSchema,
  productDetailSchema,
  storeProductListSchema,
  sessionSchema,
  storeProductFacetsSchema,
  storeSalesSchema,
} from '@shop/contracts';
import type { AdminProduct, AdminVariant } from '@shop/contracts';
import { desc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { catalogChanged } from '../../src/catalog/catalog.events.js';
import type { CatalogChanged } from '../../src/catalog/catalog.events.js';
import { productVariants } from '../../src/catalog/catalog.schema.js';
import { SaleDaysJob } from '../../src/catalog/sale-days.job.js';
import { shopDay } from '../../src/catalog/sale-price.js';
import { ShopRefresher } from '../../src/catalog/shop-refresher.js';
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
const uah = (amount: number) => ({ amount, currency: 'UAH' });
/** A day in Kyiv, so many days from today. */
const day = (offset: number) => {
  const date = new Date(`${shopDay()}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
};
const sale = (amount: number, from = 0, to = 7) => ({
  price: uah(amount),
  startsOn: day(from),
  endsOn: day(to),
});

it('shopDay is the day in Kyiv, in winter and in summer', () => {
  expect(shopDay(new Date('2026-12-31T21:59:59Z'))).toBe('2026-12-31');
  expect(shopDay(new Date('2026-12-31T22:00:00Z'))).toBe('2027-01-01');
  expect(shopDay(new Date('2026-07-01T20:59:59Z'))).toBe('2026-07-01');
  expect(shopDay(new Date('2026-07-01T21:00:00Z'))).toBe('2026-07-02');
});

describe('sale prices (#752, real Postgres)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let token: string;
  let counter = 0;
  const unique = (prefix: string) => `${prefix}-${String((counter += 1))}`;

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
    const email = 'sales@example.com';
    await database.db.insert(users).values({
      email,
      passwordHash: await hashPassword(PASSWORD),
      firstName: 'Test',
      lastName: 'User',
      role: 'staff',
    });
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email, password: PASSWORD },
    });
    token = await pastSecondFactor(database.db, sessionSchema.parse(login.json()).token);
  });

  afterAll(async () => {
    await app.close();
    await database.stop();
  });

  const admin = (
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    url: string,
    payload?: object,
  ) =>
    app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${token}` },
      ...(payload !== undefined && { payload }),
    });

  async function newCategory() {
    const response = await admin('POST', '/admin/categories', {
      name: { uk: unique('Категорія') },
      slug: unique('kategoriia'),
    });
    return adminCategorySchema.parse(response.json());
  }

  const create = async (body: object) =>
    admin('POST', '/admin/products', {
      categoryId: (await newCategory()).id,
      name: { uk: unique('Товар') },
      slug: unique('tovar'),
      status: 'active',
      ...body,
    });

  async function created(body: object): Promise<AdminProduct> {
    const response = await create(body);
    expect(response.statusCode, response.body).toBe(201);
    return adminProductSchema.parse(response.json());
  }

  const piece = (amount: number, more: object = {}) => ({
    sku: unique('SALE'),
    price: uah(amount),
    attributes: { size: unique('s') },
    ...more,
  });
  const fabric = (amount: number, more: object = {}) => ({
    measure: 'length',
    sku: unique('SALE'),
    pricePerMetre: uah(amount),
    attributes: { color: unique('c') },
    ...more,
  });

  function first(product: AdminProduct): AdminVariant {
    const [variant] = product.variants;
    if (variant === undefined) throw new Error('No variant');
    return variant;
  }

  const patch = ({ id, version }: AdminVariant, body: object) =>
    admin('PATCH', `/admin/variants/${id}`, { version, ...body });

  async function patched(variant: AdminVariant, body: object): Promise<AdminVariant> {
    const response = await patch(variant, body);
    expect(response.statusCode, response.body).toBe(200);
    return adminVariantSchema.parse(response.json());
  }

  /** What time does: moves the stored days, which the API would refuse. */
  const moveDays = (variantId: string, from: number, to: number) =>
    database.db
      .update(productVariants)
      .set({ saleStartsOn: day(from), saleEndsOn: day(to) })
      .where(eq(productVariants.id, variantId));

  async function page(slug: string) {
    const response = await app.inject({ method: 'GET', url: `/store/products/${slug}` });
    return productDetailSchema.parse(response.json());
  }

  async function list(query: string) {
    const response = await app.inject({ method: 'GET', url: `/store/products?${query}` });
    expect(response.statusCode, response.body).toBe(200);
    return storeProductListSchema.parse(response.json()).items;
  }

  const code = (response: { json: () => unknown }) =>
    problemDetailsSchema.parse(response.json()).code;

  describe('what staff enter', () => {
    it('starts, changes and ends a sale, and writes each into the history', async () => {
      const variant = first(await created({ variants: [piece(50_000)] }));
      expect(variant.sale).toBeNull();

      const planned = await patched(variant, { sale: sale(40_000, 2, 5) });
      expect(planned).toMatchObject({
        price: uah(50_000),
        sale: { ...sale(40_000, 2, 5), pricePerMetre: null, state: 'planned' },
      });
      const running = await patched(planned, { sale: sale(35_000) });
      expect(running.sale).toMatchObject({ price: uah(35_000), state: 'active' });
      // Another field leaves the sale alone, and the same sale again changes nothing.
      const renamed = await patched(running, { sku: unique('SALE') });
      expect(renamed.sale).toEqual(running.sale);
      expect((await patched(renamed, { sale: sale(35_000) })).version).toBe(renamed.version);
      expect((await patched(renamed, { sale: null })).sale).toBeNull();

      const history = await database.db
        .select({ changes: auditLog.changes })
        .from(auditLog)
        .where(eq(auditLog.entityId, variant.id))
        .orderBy(auditLog.createdAt, auditLog.id);
      const stored = { amount: 35_000, startsOn: day(0), endsOn: day(7) };
      expect(history.map(({ changes }) => changes).slice(2)).toMatchObject([
        { sale: { from: { amount: 40_000 }, to: stored } },
        { sku: {} },
        { sale: { from: stored, to: null } },
      ]);
    });

    it('takes a fabric’s sale per metre, also with a new product', async () => {
      const product = await created({ variants: [fabric(25_050, { sale: sale(20_010) })] });
      expect(first(product)).toMatchObject({
        pricePerMetre: uah(25_050),
        sale: { price: uah(2_001), pricePerMetre: uah(20_010), state: 'active' },
      });
      const odd = await patch(first(product), { sale: sale(20_005) });
      expect([odd.statusCode, code(odd)]).toEqual([400, 'validation_error']);
      expect(odd.body).toContain('/sale/price/amount');
    });

    it('refuses a sale that is not lower, is over, or has its days the wrong way round', async () => {
      const variant = first(await created({ variants: [piece(50_000)] }));
      for (const [body, status, expected] of [
        [sale(50_000), 409, 'sale_not_lower'],
        [sale(60_000, 3, 5), 409, 'sale_not_lower'],
        [sale(40_000, -5, -1), 409, 'sale_over'],
        [sale(40_000, 3, 2), 400, 'validation_error'],
        [sale(0), 400, 'validation_error'],
        [{ ...sale(40_000), endsOn: undefined }, 400, 'validation_error'],
      ] as const) {
        const response = await patch(variant, { sale: body });
        expect([response.statusCode, code(response)]).toEqual([status, expected]);
      }
      expect(code(await create({ variants: [piece(100, { sale: sale(100) })] }))).toBe(
        'sale_not_lower',
      );
      // Today may be the only day.
      expect((await patched(variant, { sale: sale(40_000, 0, 0) })).sale?.state).toBe('active');
    });

    it('keeps the normal price above a sale that is on or planned, but not above one that ended', async () => {
      const variant = first(
        await created({ variants: [piece(50_000, { sale: sale(40_000, 1, 3) })] }),
      );
      const refused = await patch(variant, { price: uah(40_000) });
      expect([refused.statusCode, code(refused)]).toEqual([409, 'sale_not_lower']);
      // Both at once is fine.
      const both = await patched(variant, { price: uah(40_000), sale: sale(30_000) });

      await moveDays(variant.id, -5, -1);
      const raised = await patched(both, { price: uah(45_000) });
      expect(raised.sale).toMatchObject({ price: uah(30_000), state: 'ended' });
      expect((await patched(raised, { price: uah(30_000) })).sale).toBeNull();
    });

    it('needs a member of staff', async () => {
      const variant = first(await created({ variants: [piece(50_000)] }));
      const response = await app.inject({
        method: 'PATCH',
        url: `/admin/variants/${variant.id}`,
        payload: { version: variant.version, sale: sale(1) },
      });
      expect(response.statusCode).toBe(401);
    });

    it('a bulk price change leaves out a product whose sale would not be lower', async () => {
      const onSale = await created({ variants: [fabric(20_000, { sale: sale(15_000) })] });
      const over = await created({ variants: [fabric(20_000, { sale: sale(15_000) })] });
      await moveDays(first(over).id, -5, -1);
      const preview = async (amount: number) => {
        const response = await admin('POST', '/admin/products/bulk/preview', {
          products: { ids: [onSale.id, over.id] },
          change: { field: 'price', change: { how: 'fixed', amount } },
        });
        const { items } = bulkProductPreviewSchema.parse(response.json());
        return Object.fromEntries(items.map(({ productId, problem }) => [productId, problem]));
      };
      expect(await preview(15_000)).toEqual({ [onSale.id]: 'below_sale_price', [over.id]: null });
      expect(await preview(15_010)).toEqual({ [onSale.id]: null, [over.id]: null });

      const variant = first(onSale);
      const saved = await admin('POST', '/admin/products/bulk', {
        products: [
          {
            productId: onSale.id,
            version: onSale.version,
            variants: [{ id: variant.id, version: variant.version, price: uah(15_000) }],
          },
        ],
      });
      expect(saved.json()).toMatchObject({ results: [{ outcome: 'invalid' }] });
    });
  });

  describe('a sale for many products', () => {
    const SALES = '/admin/products/bulk/preview';
    const save = async (products: object[]) => {
      const response = await admin('POST', '/admin/products/bulk', { products });
      expect(response.statusCode, response.body).toBe(200);
      return bulkProductResponseSchema.parse(response.json()).results;
    };
    const look = async (ids: string[], bulk: object | null) => {
      const change = { field: 'sale', sale: bulk };
      const response = await admin('POST', SALES, { products: { ids }, change });
      expect(response.statusCode, response.body).toBe(200);
      const { items } = bulkProductPreviewSchema.parse(response.json());
      return ids.map((id) => items.find(({ productId }) => productId === id));
    };
    const days = { startsOn: day(0), endsOn: day(5) };
    const percent = (basisPoints: number) => ({
      discount: { how: 'percent', basisPoints },
      ...days,
    });
    type Item = Awaited<ReturnType<typeof look>>[number];
    const editOf = (item: Item, when: 'before' | 'after') => ({
      productId: item?.productId,
      version: item?.version,
      variants: item?.variants.map(({ id, version, sale: sales }) => ({
        id,
        version: when === 'after' ? version : version + 1,
        sale: sales?.[when],
      })),
    });

    it('shows it, saves it, puts the old one back and ends it', async () => {
      const cloth = await created({
        variants: [fabric(25_050), fabric(30_000, { sale: sale(28_000, 1, 2) })],
      });
      const button = await created({ variants: [piece(9_990)] });
      const cheap = await created({ variants: [piece(500)] });
      const [first20, second20, tooCheap] = await look(
        [cloth.id, button.id, cheap.id],
        percent(-2_000),
      );
      // From the normal price, to a whole hryvnia; the sale it had is replaced.
      expect(first20?.variants).toMatchObject([
        {
          before: uah(25_050),
          after: uah(25_050),
          sale: { before: null, after: { price: uah(20_000), ...days } },
        },
        { sale: { before: sale(28_000, 1, 2), after: { price: uah(24_000), ...days } } },
      ]);
      expect(second20?.variants[0]?.sale?.after?.price).toEqual(uah(8_000));
      expect(tooCheap?.problem).toBeNull();
      const [rounded] = await look([cheap.id], percent(-500));
      expect(rounded).toMatchObject({ problem: 'sale_not_lower', variants: [] });

      const saved = await save([editOf(first20, 'after'), editOf(second20, 'after')]);
      expect(saved.map(({ outcome }) => outcome)).toEqual(['changed', 'changed']);
      expect((await page(cloth.slug)).variants.map((v) => v.pricePerMetre)).toEqual([
        uah(20_000),
        uah(24_000),
      ]);
      expect((await look([cloth.id], percent(-2_000)))[0]?.problem).toBe('unchanged');

      await save([editOf(first20, 'before')]);
      const back = adminProductSchema.parse(
        (await admin('GET', `/admin/products/${cloth.id}`)).json(),
      );
      expect(back.variants.map((v) => v.sale)).toMatchObject([
        null,
        { pricePerMetre: uah(28_000), state: 'planned' },
      ]);

      const [over, none] = await look([cloth.id, cheap.id], null);
      expect(over?.variants).toHaveLength(1);
      expect(none?.problem).toBe('unchanged');
      await save([editOf(over, 'after')]);
      expect((await look([cloth.id], null))[0]?.problem).toBe('unchanged');
    });

    it('refuses one that raises, is over or has its days the wrong way round', async () => {
      const { id } = await created({ variants: [piece(50_000)] });
      const status = async (bulk: object) =>
        (
          await admin('POST', SALES, {
            products: { ids: [id] },
            change: { field: 'sale', sale: bulk },
          })
        ).statusCode;
      expect(await status(percent(1_000))).toBe(400);
      expect(await status({ ...percent(-1_000), startsOn: day(3), endsOn: day(2) })).toBe(400);
      expect(await status({ ...percent(-1_000), startsOn: day(-3), endsOn: day(-1) })).toBe(409);
      const higher = { discount: { how: 'fixed', amount: 60_000 }, ...days };
      expect((await look([id], higher))[0]?.problem).toBe('sale_not_lower');
    });

    it('says which product was refused because its price fell since the look', async () => {
      const product = await created({ variants: [fabric(50_000)] });
      const [item] = await look([product.id], percent(-1_000));
      const cheaper = await patched(first(product), { pricePerMetre: uah(40_000) });
      const edit = editOf(item, 'after');
      const [stale] = await save([edit]);
      expect(stale?.outcome).toBe('stale_version');
      const [invalid] = await save([
        { ...edit, variants: edit.variants?.map((v) => ({ ...v, version: cheaper.version })) },
      ]);
      expect(invalid?.outcome).toBe('invalid');
    });
  });

  describe('what customers pay', () => {
    it.each([
      ['on its first day', 0, 3, 40_000],
      ['on its last day', -3, 0, 40_000],
      ['the day before', 1, 3, 50_000],
      ['the day after', -3, -1, 50_000],
    ])(
      '%s: the product, the catalog, the category and the cart agree',
      async (_when, from, to, amount) => {
        const category = await newCategory();
        const product = await created({
          categoryId: category.id,
          variants: [piece(50_000, { sale: sale(40_000) })],
        });
        const variant = first(product);
        await moveDays(variant.id, from, to);
        await admin('PUT', `/admin/variants/${variant.id}/stock`, {
          available: 5,
          version: 1,
          reason: 'count',
        });

        expect((await page(product.slug)).variants[0]?.price).toEqual(uah(amount));
        const [card] = await list(`category=${category.slug}`);
        expect(card?.priceFrom).toEqual(uah(amount));
        const response = await app.inject({ method: 'GET', url: '/store/categories' });
        const listed = storeCategoryListSchema.parse(response.json()).items;
        expect(listed.find(({ id }) => id === category.id)?.priceFrom).toEqual(uah(amount));
        const added = await app.inject({
          method: 'POST',
          url: '/store/cart/items',
          payload: { variantId: variant.id, quantity: 2 },
        });
        expect(cartSchema.parse(added.json()).subtotal).toEqual(uah(amount * 2));
      },
    );

    it('filters and sorts by the price of the sale, per metre for fabric', async () => {
      const category = await newCategory();
      const add = (variant: object) => created({ categoryId: category.id, variants: [variant] });
      const reduced = await add(fabric(90_000, { sale: sale(30_000) }));
      const middle = await add(fabric(50_000));
      const cheap = await add(fabric(20_000));
      const ids = async (query: string) =>
        (await list(`category=${category.slug}&${query}`)).map(({ id }) => id);

      expect(await ids('sort=price_asc')).toEqual([cheap.id, reduced.id, middle.id]);
      expect(await ids('sort=price_desc')).toEqual([middle.id, reduced.id, cheap.id]);
      expect(await ids('minPrice=25000&maxPrice=35000')).toEqual([reduced.id]);
      expect(await ids('minPrice=80000')).toEqual([]);
    });
  });

  describe('what customers see of a sale', () => {
    it('gives the old price as it is read, the percent rounded down and the last day', async () => {
      const category = await newCategory();
      const product = await created({
        categoryId: category.id,
        variants: [fabric(30_000, { sale: sale(20_000) }), fabric(50_000)],
      });
      const expected = { oldPrice: uah(30_000), percent: 33, endsOn: day(7) };
      const [reduced, normal] = (await page(product.slug)).variants;
      expect(reduced).toMatchObject({ pricePerMetre: uah(20_000), sale: expected });
      expect(normal?.sale).toBeNull();
      const [card] = await list(`category=${category.slug}`);
      expect(card).toMatchObject({ priceFrom: uah(20_000), sale: expected });

      for (const [from, to] of [
        [1, 3],
        [-3, -1],
      ] as const) {
        await moveDays(first(product).id, from, to);
        expect((await page(product.slug)).variants[0]?.sale).toBeNull();
        expect((await list(`category=${category.slug}`))[0]?.sale).toBeNull();
      }
    });

    it('lists only what is on sale, each with its reduced variant, and says whether there is any', async () => {
      const everywhere = async () =>
        storeSalesSchema.parse((await app.inject({ url: '/store/sales' })).json()).active;
      await database.db
        .update(productVariants)
        .set({ salePriceAmount: null, saleStartsOn: null, saleEndsOn: null })
        .where(sql`true`);
      const category = await newCategory();
      const add = (...variants: object[]) => created({ categoryId: category.id, variants });
      await add(piece(10_000));
      await add(piece(20_000, { sale: sale(15_000, 1, 2) }));
      expect(await everywhere()).toBe(false);
      expect(await list('onSale=true')).toEqual([]);

      // The cheapest variant is not the one on sale.
      const mixed = await add(piece(10_000), piece(50_000, { sale: sale(40_000) }));
      expect(await everywhere()).toBe(true);
      expect(await list('onSale=true')).toMatchObject([
        { id: mixed.id, priceFrom: uah(40_000), sale: { oldPrice: uah(50_000), percent: 20 } },
      ]);
      expect(await list('onSale=true&maxPrice=30000')).toEqual([]);
      // The total is counted without the cards (#792), so it is checked beside the list.
      const total = async (query: string) =>
        storeProductListSchema.parse((await app.inject({ url: `/store/products?${query}` })).json())
          .total;
      expect(await total('onSale=true')).toBe(1);
      expect(await total(`category=${category.slug}`)).toBe(3);
      const facets = await app.inject({ url: '/store/facets?onSale=true' });
      expect(storeProductFacetsSchema.parse(facets.json()).total).toBe(1);
      expect((await app.inject({ url: '/store/products?onSale=yes' })).statusCode).toBe(400);

      // Nobody can see a draft, so it needs no link.
      await admin('PATCH', `/admin/products/${mixed.id}`, { version: 1, status: 'draft' });
      expect(await everywhere()).toBe(false);
    });

    it('starting or ending a sale renews every page of the shop, another edit only the product’s', async () => {
      const variant = first(await created({ variants: [piece(50_000)] }));
      const kind = async () => {
        const [event] = await database.db
          .select()
          .from(outboxEvents)
          .where(eq(outboxEvents.aggregateId, variant.productId))
          .orderBy(desc(outboxEvents.createdAt), desc(outboxEvents.id))
          .limit(1);
        return event?.payload;
      };
      const started = await patched(variant, { sale: sale(40_000) });
      expect(await kind()).toEqual({ kind: 'sale' });
      const renamed = await patched(started, { sku: unique('SALE') });
      expect(await kind()).toEqual({ kind: 'product' });
      await patched(renamed, { sale: null });
      expect(await kind()).toEqual({ kind: 'sale' });
    });

    it('so does a product or variant with a sale that comes or goes, and a bulk edit', async () => {
      const kinds = async () => {
        const rows = await database.db
          .select()
          .from(outboxEvents)
          .where(eq(outboxEvents.eventType, catalogChanged.type));
        await database.db.delete(outboxEvents);
        return rows.map(({ payload }) => (payload as CatalogChanged).kind);
      };
      const plain = await created({ variants: [piece(50_000)] });
      await kinds();
      const reduced = await created({
        variants: [piece(50_000), piece(50_000, { sale: sale(40_000) })],
      });
      expect(await kinds()).toEqual(['category', 'sale']);

      const status = (id: string, version: number, to: string) =>
        admin('PATCH', `/admin/products/${id}`, { version, status: to });
      await status(reduced.id, 1, 'draft');
      await status(plain.id, 1, 'draft');
      expect((await kinds()).toSorted()).toEqual(['product', 'sale']);
      await admin('PATCH', `/admin/products/${reduced.id}`, { version: 2, name: { uk: 'Льон' } });
      expect(await kinds()).toEqual(['product']);

      const bulk = async (edit: object) => {
        const response = await admin('POST', '/admin/products/bulk', { products: [edit] });
        expect(response.json()).toMatchObject({ results: [{ outcome: 'changed' }] });
        return kinds();
      };
      expect(await bulk({ productId: reduced.id, version: 3, status: 'active' })).toEqual(['sale']);
      expect(await bulk({ productId: plain.id, version: 2, status: 'active' })).toEqual([
        'product',
      ]);
      const { id, version } = first(plain);
      const variants = [{ id, version, sale: sale(30_000) }];
      expect(await bulk({ productId: plain.id, version: 3, variants })).toEqual(['sale']);

      const [kept, onSale] = reduced.variants;
      await admin('DELETE', `/admin/variants/${onSale?.id ?? ''}?version=1`);
      expect(await kinds()).toEqual(['sale']);
      await admin(
        'POST',
        `/admin/products/${reduced.id}/variants`,
        piece(9_000, { sale: sale(8_000) }),
      );
      expect(await kinds()).toEqual(['sale']);
      expect(kept).toBeDefined();
      await admin('DELETE', `/admin/products/${reduced.id}?version=4`);
      expect(await kinds()).toEqual(['sale']);
    });
  });

  it('the database refuses half a sale, one that is not lower and days the wrong way round', async () => {
    const { id } = first(await created({ variants: [piece(50_000)] }));
    const write = (salePriceAmount: number | null, saleStartsOn: string, saleEndsOn: string) =>
      database.db
        .update(productVariants)
        .set({ salePriceAmount, saleStartsOn, saleEndsOn })
        .where(eq(productVariants.id, id));
    await expect(write(null, day(0), day(1))).rejects.toThrow();
    await expect(write(50_000, day(0), day(1))).rejects.toThrow();
    await expect(write(0, day(0), day(1))).rejects.toThrow();
    await expect(write(40_000, day(1), day(0))).rejects.toThrow();
  });

  describe('the job after midnight', () => {
    it.each([
      ['a sale starts today', 0, 5, true],
      ['a sale ended yesterday', -5, -1, true],
      ['a sale goes on', -1, 0, false],
      ['a sale ended before', -5, -2, false],
    ])('%s', async (_what, from, to, refreshed) => {
      await database.db
        .update(productVariants)
        .set({ salePriceAmount: null, saleStartsOn: null, saleEndsOn: null })
        .where(sql`true`);
      const { id } = first(await created({ variants: [piece(50_000, { sale: sale(40_000) })] }));
      await moveDays(id, from, to);
      const shop = new ShopRefresher(database.db, {
        storefrontUrl: 'http://127.0.0.1:1',
        secret: randomUUID(),
      });
      const everything = vi.spyOn(shop, 'everything').mockResolvedValue();
      await new SaleDaysJob(database.db, shop).handle();
      expect(everything).toHaveBeenCalledTimes(refreshed ? 1 : 0);
    });
  });
});
