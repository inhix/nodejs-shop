import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  adminCategorySchema,
  adminProductSchema,
  adminVariantSchema,
  categoryDetailSchema,
  problemDetailsSchema,
  validationProblemSchema,
  productDetailSchema,
  sessionSchema,
  storeCategoryListSchema,
  storeProductAddressesSchema,
  storeProductFacetsSchema,
  storeProductListSchema,
} from '@shop/contracts';
import type { AdminProduct } from '@shop/contracts';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import {
  categories as categoriesTable,
  productImages,
  productVariants,
} from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { stockLevels } from '../../src/inventory/inventory.schema.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { pastSecondFactor } from '../support/second-factor.js';

const PASSWORD = 'correct horse battery staple';

/**
 * The tree used below:
 *   clothing ── women ── dresses
 *            └─ men
 *   other
 */
describe('storefront catalog (real Postgres)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let staffToken: string;
  let counter = 0;
  const category: Record<
    'clothing' | 'women' | 'dresses' | 'men' | 'other',
    { id: string; slug: string }
  > = {} as never;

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

    const email = 'store-staff@example.com';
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
    staffToken = await pastSecondFactor(database.db, sessionSchema.parse(login.json()).token);

    category.clothing = await newCategory('Одяг', 'Clothing', null);
    category.women = await newCategory('Жіноче', 'Women', category.clothing.id);
    category.dresses = await newCategory('Сукні', undefined, category.women.id);
    category.men = await newCategory('Чоловіче', 'Men', category.clothing.id);
    category.other = await newCategory('Інше', 'Other', null);
  });

  afterAll(async () => {
    await app.close();
    await database.stop();
  });

  function unique(prefix: string): string {
    counter += 1;
    return `${prefix}-${String(counter)}`;
  }

  async function admin(
    method: 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    url: string,
    payload?: Record<string, unknown>,
  ) {
    const headers = { authorization: `Bearer ${staffToken}` };
    return payload === undefined
      ? app.inject({ method, url, headers })
      : app.inject({ method, url, headers, payload });
  }

  async function newCategory(uk: string, en: string | undefined, parentId: string | null) {
    const response = await admin('POST', '/admin/categories', {
      name: en === undefined ? { uk } : { uk, en },
      slug: unique('cat'),
      parentId,
    });
    const created = adminCategorySchema.parse(response.json());
    return { id: created.id, slug: created.slug };
  }

  /** An active product with one variant per price; `stock` units of the first variant. */
  async function newProduct(
    categoryId: string,
    prices: readonly number[],
    options: { status?: string; stock?: number; en?: string } = {},
  ): Promise<AdminProduct> {
    const response = await admin('POST', '/admin/products', {
      categoryId,
      name:
        options.en === undefined
          ? { uk: unique('Товар') }
          : { uk: unique('Товар'), en: options.en },
      description: { uk: 'Опис' },
      status: options.status ?? 'active',
      variants: prices.map((amount, index) => ({
        sku: unique('SKU'),
        price: { amount, currency: 'UAH' },
        attributes: { option: String(index) },
      })),
    });
    const product = adminProductSchema.parse(response.json());
    const first = product.variants[0];
    if (options.stock !== undefined && first !== undefined) {
      await admin('PUT', `/admin/variants/${first.id}/stock`, {
        available: options.stock,
        version: 1,
        reason: 'received',
      });
    }
    return product;
  }

  async function list(query: string) {
    const response = await app.inject({ method: 'GET', url: `/store/products?${query}` });
    expect(response.statusCode).toBe(200);
    return storeProductListSchema.parse(response.json());
  }

  /** Every page of a list, following `nextCursor`. */
  async function allPages(query: string, limit = 2): Promise<string[]> {
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await list(
        `${query}&limit=${String(limit)}${cursor === null ? '' : `&cursor=${cursor}`}`,
      );
      ids.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
    } while (cursor !== null);
    return ids;
  }

  it('needs no session', async () => {
    expect((await app.inject({ method: 'GET', url: '/store/categories' })).statusCode).toBe(200);
  });

  it('lists categories in the requested language, falling back to Ukrainian', async () => {
    const english = storeCategoryListSchema.parse(
      (await app.inject({ method: 'GET', url: '/store/categories?locale=en' })).json(),
    );
    const byId = new Map(english.items.map((item) => [item.id, item]));
    expect(byId.get(category.women.id)).toMatchObject({
      name: 'Women',
      parentId: category.clothing.id,
    });
    expect(byId.get(category.dresses.id)?.name).toBe('Сукні');
  });

  describe('category totals and images (#392)', () => {
    async function categories() {
      const response = await app.inject({ method: 'GET', url: '/store/categories' });
      expect(response.statusCode).toBe(200);
      const { items } = storeCategoryListSchema.parse(response.json());
      return new Map(items.map((item) => [item.id, item]));
    }

    async function newFabric(categoryId: string, perMetre: number): Promise<AdminProduct> {
      const response = await admin('POST', '/admin/products', {
        categoryId,
        name: { uk: unique('Льон') },
        status: 'active',
        variants: [
          {
            measure: 'length',
            sku: unique('FAB'),
            pricePerMetre: { amount: perMetre, currency: 'UAH' },
          },
        ],
      });
      return adminProductSchema.parse(response.json());
    }

    async function addImage(product: AdminProduct, name: string, sortOrder = 0): Promise<string> {
      const key = `products/${product.id}/${name}.jpg`;
      await database.db
        .insert(productImages)
        .values({ productId: product.id, s3Key: key, sortOrder });
      return key;
    }

    it('counts what customers can see, subcategories included, as the catalog does', async () => {
      const top = await newCategory('Тканини', undefined, null);
      const linen = await newCategory('Льон', undefined, top.id);
      const thin = await newCategory('Тонкий льон', undefined, linen.id);
      const empty = await newCategory('Порожня', undefined, top.id);
      await newFabric(top.id, 90_000);
      await newFabric(linen.id, 24_550);
      const thinOne = await newFabric(thin.id, 30_000);
      // None of these is on sale.
      const gone = await newFabric(linen.id, 1_000);
      await admin('DELETE', `/admin/products/${gone.id}?version=1`);
      const draft = await newFabric(linen.id, 1_000);
      await admin('PATCH', `/admin/products/${draft.id}`, { version: 1, status: 'draft' });

      const byId = await categories();
      expect(byId.get(top.id)).toMatchObject({
        productCount: 3,
        measure: 'length',
        // Per metre, though stored per 10 cm.
        priceFrom: { amount: 24_550, currency: 'UAH' },
      });
      expect(byId.get(linen.id)).toMatchObject({ productCount: 2 });
      expect(byId.get(thin.id)).toMatchObject({
        productCount: 1,
        priceFrom: { amount: 30_000, currency: 'UAH' },
      });
      expect(byId.get(empty.id)).toMatchObject({
        productCount: 0,
        measure: null,
        priceFrom: null,
        imageUrl: null,
      });
      for (const { id, slug } of [top, linen, thin, empty]) {
        expect((await list(`category=${slug}`)).total).toBe(byId.get(id)?.productCount);
      }

      // A deleted variant is not a price.
      const cheap = await admin('POST', `/admin/products/${thinOne.id}/variants`, {
        measure: 'length',
        sku: unique('FAB'),
        pricePerMetre: { amount: 500, currency: 'UAH' },
        attributes: { color: 'red' },
      });
      expect(cheap.statusCode).toBe(201);
      expect((await categories()).get(thin.id)?.priceFrom?.amount).toBe(500);
      const variantId = adminVariantSchema.parse(cheap.json()).id;
      await admin('DELETE', `/admin/variants/${variantId}?version=1`);
      expect((await categories()).get(thin.id)?.priceFrom?.amount).toBe(30_000);
    });

    it('gives no price for a category that mixes pieces and fabric', async () => {
      const mixed = await newCategory('Рукоділля', undefined, null);
      const pieces = await newCategory('Нитки', undefined, mixed.id);
      await newFabric(mixed.id, 50_000);
      await newProduct(pieces.id, [900, 700]);
      const byId = await categories();
      expect(byId.get(mixed.id)).toMatchObject({ productCount: 2, measure: null, priceFrom: null });
      expect(byId.get(pieces.id)).toMatchObject({
        measure: 'piece',
        priceFrom: { amount: 700, currency: 'UAH' },
      });
    });

    it('shows its own image, else the first image of its newest product that has one', async () => {
      const top = await newCategory('Фото', undefined, null);
      const child = await newCategory('Фото нижче', undefined, top.id);
      const older = await newProduct(top.id, [100]);
      const newer = await newProduct(child.id, [100]);
      await newProduct(top.id, [100]); // The newest, but without images.
      const hidden = await newProduct(top.id, [100], { status: 'draft' });
      await addImage(hidden, unique('hidden'));
      await addImage(older, unique('older'));
      await addImage(newer, unique('second'), 1);
      const first = await addImage(newer, unique('first'), 0);

      const urlOf = async () => (await categories()).get(top.id)?.imageUrl ?? '';
      expect((await urlOf()).endsWith(`/${first}`)).toBe(true);
      const own = `categories/${top.id}/own.jpg`;
      await database.db
        .update(categoriesTable)
        .set({ imageKey: own })
        .where(eq(categoriesTable.id, top.id));
      expect((await urlOf()).endsWith(`/${own}`)).toBe(true);
    });
  });

  it("includes subcategories' products in a category's list", async () => {
    const dress = await newProduct(category.dresses.id, [100]);
    const shirt = await newProduct(category.men.id, [100]);
    const other = await newProduct(category.other.id, [100]);
    const clothing = await allPages(`category=${category.clothing.slug}`);
    expect(clothing).toEqual(expect.arrayContaining([dress.id, shirt.id]));
    expect(clothing).not.toContain(other.id);
    expect(await allPages(`category=${category.women.slug}`)).toEqual(
      expect.arrayContaining([dress.id]),
    );
    const unknown = await app.inject({
      method: 'GET',
      url: '/store/products?category=no-such-category',
    });
    expect(unknown.statusCode).toBe(404);
  });

  it('shows only active products and live variants', async () => {
    const shop = await newCategory('Видимість', undefined, null);
    const active = await newProduct(shop.id, [100, 200]);
    const draft = await newProduct(shop.id, [100], { status: 'draft' });
    const archived = await newProduct(shop.id, [100], { status: 'archived' });
    const deleted = await newProduct(shop.id, [100]);
    await admin('DELETE', `/admin/products/${deleted.id}?version=1`);
    const second = active.variants[1];
    if (second === undefined) throw new Error('No variant');
    await admin('DELETE', `/admin/variants/${second.id}?version=1`);

    expect(await allPages(`category=${shop.slug}`)).toEqual([active.id]);
    for (const hidden of [draft, archived, deleted]) {
      const page = await app.inject({ method: 'GET', url: `/store/products/${hidden.slug}` });
      expect(page.statusCode).toBe(404);
    }
    const page = productDetailSchema.parse(
      (await app.inject({ method: 'GET', url: `/store/products/${active.slug}` })).json(),
    );
    expect(page.variants.map((variant) => variant.id)).toEqual([active.variants[0]?.id]);
    // The card's lowest price ignores the deleted (more expensive) variant either way.
    expect((await list(`category=${shop.slug}`)).items[0]?.priceFrom).toEqual({
      amount: 100,
      currency: 'UAH',
    });
  });

  it('gives the sitemap the address and languages of every product a customer can see (#801)', async () => {
    const both = await newProduct(category.men.id, [100], { en: 'Shirt' });
    const soldOut = await newProduct(category.men.id, [100]);
    const gone = await newCategory('Зайве', undefined, null);
    const hidden = [
      await newProduct(category.men.id, [100], { status: 'draft' }),
      await newProduct(category.men.id, [100]),
      await newProduct(category.men.id, [100]),
      await newProduct(gone.id, [100]),
    ];
    const removed = await admin('DELETE', `/admin/products/${hidden[1]?.id ?? ''}?version=1`);
    expect(removed.statusCode).toBe(204);
    await database.db
      .update(productVariants)
      .set({ deletedAt: new Date() })
      .where(eq(productVariants.productId, hidden[2]?.id ?? ''));
    await database.db
      .update(categoriesTable)
      .set({ deletedAt: new Date() })
      .where(eq(categoriesTable.id, gone.id));

    const response = await app.inject({ method: 'GET', url: '/store/product-addresses' });
    const { items } = storeProductAddressesSchema.parse(response.json());

    expect(items.slice(0, 2)).toEqual([
      { slug: soldOut.slug, languages: ['uk'] },
      { slug: both.slug, languages: ['uk', 'en'] },
    ]);
    const slugs = items.map((item) => item.slug);
    for (const product of hidden) expect(slugs).not.toContain(product.slug);
    expect(items).toHaveLength((await list('limit=1')).total);
  });

  it('ignores deleted variants for the price, the price filters and the in-stock flag (#109)', async () => {
    const shop = await newCategory('Видалені варіанти', undefined, null);
    // The cheap variant has stock; deleting it must leave neither its price nor its stock.
    const product = await newProduct(shop.id, [100, 900], { stock: 5 });
    const cheap = product.variants[0];
    if (cheap === undefined) throw new Error('No variant');
    expect((await admin('DELETE', `/admin/variants/${cheap.id}?version=1`)).statusCode).toBe(204);

    const [card] = (await list(`category=${shop.slug}`)).items;
    expect(card).toMatchObject({ priceFrom: { amount: 900, currency: 'UAH' }, inStock: false });
    expect((await list(`category=${shop.slug}&maxPrice=500`)).items).toEqual([]);
    expect((await list(`category=${shop.slug}&inStock=true`)).items).toEqual([]);
  });

  it('shows nothing in stock when all of it is reserved (#109)', async () => {
    const shop = await newCategory('Зарезервовано', undefined, null);
    const product = await newProduct(shop.id, [100], { stock: 3 });
    // What checkout will do (Phase 3): reserve every unit.
    await database.pool.query('UPDATE stock_levels SET reserved = on_hand WHERE variant_id = $1', [
      product.variants[0]?.id,
    ]);
    expect((await list(`category=${shop.slug}`)).items[0]?.inStock).toBe(false);
    expect((await list(`category=${shop.slug}&inStock=true`)).items).toEqual([]);
    const page = productDetailSchema.parse(
      (await app.inject({ method: 'GET', url: `/store/products/${product.slug}` })).json(),
    );
    expect(page.variants.map((variant) => variant.inStock)).toEqual([false]);
  });

  it('takes the lowest price from what is in stock, of all only when nothing is (#432 Q9)', async () => {
    const shop = await newCategory('Ціна з наявного', undefined, null);
    const cheapSoldOut = await newProduct(shop.id, [500, 100, 900], { stock: 1 });
    const soldOut = await newProduct(shop.id, [700, 300]);
    const url = `category=${shop.slug}`;
    const prices = async (query: string) =>
      (await list(`${url}&${query}`)).items.map((item) => [item.id, item.priceFrom.amount]);
    const tilePrice = async () => {
      const response = await app.inject({ method: 'GET', url: '/store/categories' });
      const { items } = storeCategoryListSchema.parse(response.json());
      return items.find((item) => item.id === shop.id)?.priceFrom?.amount;
    };

    // Filters, order and pages go by the price shown; what is sold out comes last (#779).
    expect(await prices('sort=price_asc')).toEqual([
      [cheapSoldOut.id, 500],
      [soldOut.id, 300],
    ]);
    expect(await prices('inStock=true&maxPrice=400')).toEqual([]);
    expect((await list(`${url}&inStock=true&maxPrice=400`)).total).toBe(0);
    expect(await prices('inStock=true&maxPrice=500')).toEqual([[cheapSoldOut.id, 500]]);
    expect(await list(`${url}&minPrice=400`)).toMatchObject({
      total: 1,
      items: [{ id: cheapSoldOut.id }],
    });
    const facets = await app.inject({ method: 'GET', url: `/store/facets?${url}&maxPrice=400` });
    expect(storeProductFacetsSchema.parse(facets.json()).total).toBe(1);
    // The category's tile: a sold-out product does not set its price either.
    expect(await tilePrice()).toBe(500);

    // The last one is reserved: now nothing can be bought.
    await database.pool.query('UPDATE stock_levels SET reserved = on_hand WHERE variant_id = $1', [
      cheapSoldOut.variants[0]?.id,
    ]);
    expect(await prices('sort=price_asc')).toEqual([
      [cheapSoldOut.id, 100],
      [soldOut.id, 300],
    ]);
    expect(await tilePrice()).toBe(100);
  });

  it('hides deleted categories, and their slug answers 404 (#109)', async () => {
    const gone = await newCategory('Видалена', undefined, null);
    expect((await admin('DELETE', `/admin/categories/${gone.id}?version=1`)).statusCode).toBe(204);
    const categories = storeCategoryListSchema.parse(
      (await app.inject({ method: 'GET', url: '/store/categories' })).json(),
    );
    expect(categories.items.map((item) => item.id)).not.toContain(gone.id);
    const products = await app.inject({
      method: 'GET',
      url: `/store/products?category=${gone.slug}`,
    });
    expect(products.statusCode).toBe(404);
  });

  describe('former addresses (#626)', () => {
    const productAt = async (slug: string) => {
      const response = await app.inject({ method: 'GET', url: `/store/products/${slug}` });
      return response.statusCode === 200
        ? productDetailSchema.parse(response.json()).slug
        : response.statusCode;
    };
    const categoryAt = async (slug: string) => {
      const response = await app.inject({
        method: 'GET',
        url: `/store/categories/${slug}?locale=en`,
      });
      return response.statusCode === 200
        ? categoryDetailSchema.parse(response.json()).slug
        : response.statusCode;
    };
    const editProduct = async (id: string, change: Record<string, unknown>) => {
      const current = await app.inject({
        method: 'GET',
        url: `/admin/products/${id}`,
        headers: { authorization: `Bearer ${staffToken}` },
      });
      const { version } = adminProductSchema.parse(current.json());
      return admin('PATCH', `/admin/products/${id}`, { version, ...change });
    };

    it('finds a product by every address it had, and says where it is now', async () => {
      const { id, slug: first } = await newProduct(category.other.id, [100]);
      const [second, third] = [unique('second'), unique('third')];
      await editProduct(id, { slug: second });
      await editProduct(id, { slug: third });
      for (const slug of [first, second, third]) expect(await productAt(slug)).toBe(third);

      // Back to the first: it is the address again, and the others lead to it.
      await editProduct(id, { slug: first });
      for (const slug of [first, second, third]) expect(await productAt(slug)).toBe(first);
    });

    it('leaves a former address to the product that takes it, hidden or not', async () => {
      const moved = await newProduct(category.other.id, [100]);
      await editProduct(moved.id, { slug: unique('moved') });
      const other = await newProduct(category.other.id, [100]);
      expect((await editProduct(other.id, { slug: moved.slug })).statusCode).toBe(200);
      expect(await productAt(moved.slug)).toBe(moved.slug);

      await editProduct(other.id, { status: 'archived' });
      expect(await productAt(moved.slug)).toBe(404);
      expect(await productAt(other.slug)).toBe(404);
    });

    it('leaves a former address to a new product and a new category', async () => {
      const moved = await newProduct(category.other.id, [100]);
      await editProduct(moved.id, { slug: unique('moved') });
      const taken = await admin('POST', '/admin/products', {
        categoryId: category.other.id,
        name: { uk: 'Новий' },
        slug: moved.slug,
        status: 'draft',
        variants: [{ sku: unique('SKU'), price: { amount: 100, currency: 'UAH' }, attributes: {} }],
      });
      expect(taken.statusCode).toBe(201);
      expect(await productAt(moved.slug)).toBe(404);

      const old = await newCategory('Стара', undefined, null);
      await admin('PATCH', `/admin/categories/${old.id}`, { version: 1, slug: unique('moved') });
      const fresh = await admin('POST', '/admin/categories', {
        name: { uk: 'Нова' },
        slug: old.slug,
        parentId: null,
      });
      expect(fresh.statusCode).toBe(201);
      expect(await categoryAt(old.slug)).toBe(old.slug);
    });

    it('answers 404 for a deleted product, under every address', async () => {
      const { id, slug } = await newProduct(category.other.id, [100]);
      const now = unique('moved');
      await editProduct(id, { slug: now });
      await admin('DELETE', `/admin/products/${id}?version=2`);
      expect([await productAt(slug), await productAt(now)]).toEqual([404, 404]);
    });

    it('finds a category and its products by a former address, until it is deleted', async () => {
      const { id, slug: old } = await newCategory('Льон', 'Linen', null);
      const product = await newProduct(id, [100]);
      const now = unique('moved');
      await admin('PATCH', `/admin/categories/${id}`, { version: 1, slug: now });

      expect([await categoryAt(old), await categoryAt(now)]).toEqual([now, now]);
      expect((await list(`category=${old}`)).items.map((item) => item.id)).toEqual([product.id]);
      expect(await categoryAt('nema-takoi')).toBe(404);

      await admin('DELETE', `/admin/products/${product.id}?version=1`);
      expect((await admin('DELETE', `/admin/categories/${id}?version=2`)).statusCode).toBe(204);
      expect([await categoryAt(old), await categoryAt(now)]).toEqual([404, 404]);
    });

    it('keeps one owner when an address is left and taken at the same moment', async () => {
      const leaving = await newProduct(category.other.id, [100]);
      const taking = await newProduct(category.other.id, [100]);
      const moved = unique('moved');
      const [left, took] = await Promise.all([
        editProduct(leaving.id, { slug: moved }),
        editProduct(taking.id, { slug: leaving.slug }),
      ]);
      expect(left.statusCode).toBe(200);
      // Refused when it came first; either way the address has one owner.
      expect([200, 409]).toContain(took.statusCode);
      expect(await productAt(leaving.slug)).toBe(took.statusCode === 200 ? leaving.slug : moved);
    });
  });

  it('gives search fields in their own language only, and the text in either (#630)', async () => {
    const texts = {
      seoTitle: { uk: 'Льон на метраж' },
      seoDescription: { uk: 'Відріз від 0,5 м.', en: 'Cut from 0.5 m.' },
    };
    const { id, slug } = await newCategory('Льон', 'Linen', null);
    await admin('PATCH', `/admin/categories/${id}`, {
      version: 1,
      description: { uk: 'Льон дихає.', ru: 'Лён дышит.' },
      ...texts,
    });
    const product = await newProduct(id, [100]);
    await admin('PATCH', `/admin/products/${product.id}`, { version: 1, ...texts });

    const read = async (locale: string) => {
      const get = async (path: string): Promise<unknown> => {
        const response = await app.inject({
          method: 'GET',
          url: `/store/${path}?locale=${locale}`,
        });
        return response.json();
      };
      return {
        category: categoryDetailSchema.parse(await get(`categories/${slug}`)),
        product: productDetailSchema.parse(await get(`products/${product.slug}`)),
      };
    };
    const uk = { seoTitle: 'Льон на метраж', seoDescription: 'Відріз від 0,5 м.' };
    // An English page keeps its English name rather than take a Ukrainian title.
    const en = { seoTitle: null, seoDescription: 'Cut from 0.5 m.' };
    // Which languages their names are in, whatever the language asked for (#729).
    expect(await read('uk')).toMatchObject({
      category: {
        ...uk,
        description: 'Льон дихає.',
        descriptionLanguage: 'uk',
        languages: ['uk', 'en'],
      },
      product: { ...uk, languages: ['uk'] },
    });
    expect(await read('en')).toMatchObject({
      category: {
        ...en,
        description: 'Льон дихає.',
        descriptionLanguage: 'uk',
        languages: ['uk', 'en'],
      },
      product: { ...en, languages: ['uk'] },
    });

    await admin('PATCH', `/admin/products/${product.id}`, {
      version: 2,
      name: { uk: 'Льон', ru: 'Лён' },
    });
    const russian = await read('ru');
    expect(russian.product).toMatchObject({ name: 'Лён', languages: ['uk', 'ru'] });
    expect(russian.category).toMatchObject({
      description: 'Лён дышит.',
      descriptionLanguage: 'ru',
    });
    const lists = await Promise.all(
      [`products?category=${slug}&locale=ru`, 'categories?locale=ru'].map((path) =>
        app.inject({ method: 'GET', url: `/store/${path}` }),
      ),
    );
    expect(storeProductListSchema.parse(lists[0]?.json()).items[0]?.languages).toEqual([
      'uk',
      'ru',
    ]);
    const listed = storeCategoryListSchema.parse(lists[1]?.json()).items;
    expect(listed.find((item) => item.slug === slug)).toMatchObject({
      name: 'Льон',
      languages: ['uk', 'en'],
    });
  });

  it('shows a product page in the requested language, with in-stock flags but no counts', async () => {
    const product = await newProduct(category.other.id, [100, 200], { stock: 3, en: 'Lamp' });
    const response = await app.inject({
      method: 'GET',
      url: `/store/products/${product.slug}?locale=en`,
    });
    const page = productDetailSchema.parse(response.json());
    expect(page).toMatchObject({ name: 'Lamp', description: 'Опис' });
    expect(page.category.name).toBe('Other');
    expect(page.variants.map((variant) => variant.inStock)).toEqual([true, false]);
    expect(response.body).not.toMatch(/onHand|reserved|available/);
    // The list too, which had no such check (#128). The fields themselves are pinned in
    // packages/contracts (catalog.spec.ts).
    const list = await app.inject({
      method: 'GET',
      url: `/store/products?category=${category.other.slug}`,
    });
    expect(list.statusCode).toBe(200);
    expect(list.body).not.toMatch(/onHand|reserved|available|quantity/);
  });

  describe('filters and sorts, across pages', () => {
    let shop: { id: string; slug: string };
    let byPrice: AdminProduct[];

    beforeAll(async () => {
      shop = await newCategory('Сортування', undefined, null);
      // Created in this order, so "newest" is the reverse. Two share a price: the id breaks ties.
      byPrice = [];
      for (const [prices, stock] of [
        [[500], 1],
        [[100, 900], 0],
        [[300], 2],
        [[300], 0],
        [[700], 1],
      ] as const) {
        byPrice.push(await newProduct(shop.id, prices, { stock }));
      }
    });

    it('sorts newest first by default, and what is sold out last (#779)', async () => {
      const [first, second, third, fourth, fifth] = byPrice.map((product) => product.id);
      expect(await allPages(`category=${shop.slug}`)).toEqual([
        fifth,
        third,
        first,
        fourth,
        second,
      ]);
    });

    it('goes on where the page ended when a product sells out in between (#779)', async () => {
      const category = await newCategory('Розкупили', undefined, null);
      const made: AdminProduct[] = [];
      for (let index = 0; index < 4; index += 1) {
        made.push(await newProduct(category.id, [100], { stock: 1 }));
      }
      const [a, b, c, d] = made.map((product) => product.id);
      const page = await list(`category=${category.slug}&limit=2`);
      expect(page.items.map((item) => item.id)).toEqual([d, c]);
      await database.db
        .update(stockLevels)
        .set({ onHand: 0 })
        .where(inArray(stockLevels.variantId, made[1]?.variants.map((v) => v.id) ?? []));
      const next = await list(`category=${category.slug}&limit=2&cursor=${page.nextCursor ?? ''}`);
      expect(next.items.map((item) => item.id)).toEqual([a, b]);
    });

    it('sorts by lowest price, both ways, without gaps or repeats', async () => {
      const ascending = await allPages(`category=${shop.slug}&sort=price_asc`);
      const prices = new Map(
        byPrice.map((product) => [
          product.id,
          Math.min(...product.variants.map((v) => v.price.amount)),
        ]),
      );
      expect(ascending.map((id) => prices.get(id))).toEqual([300, 500, 700, 100, 300]);
      expect(new Set(ascending).size).toBe(5);
      const descending = await allPages(`category=${shop.slug}&sort=price_desc`);
      expect(descending.map((id) => prices.get(id))).toEqual([700, 500, 300, 300, 100]);
      // Each part is turned around, and what is sold out stays last.
      const [inStock, soldOut] = [ascending.slice(0, 3), ascending.slice(3)];
      expect(descending).toEqual([...inStock.toReversed(), ...soldOut.toReversed()]);
    });

    it('filters by price range and by stock', async () => {
      const ranged = await list(`category=${shop.slug}&minPrice=300&maxPrice=500&sort=price_asc`);
      expect(ranged.items.map((item) => item.priceFrom.amount)).toEqual([300, 500, 300]);
      const inStock = await list(`category=${shop.slug}&inStock=true`);
      expect(inStock.items.every((item) => item.inStock)).toBe(true);
      expect(inStock.items).toHaveLength(3);
      const everything = await list(`category=${shop.slug}`);
      expect(everything.items.filter((item) => !item.inStock)).toHaveLength(2);
    });

    it('refuses a cursor from another sort', async () => {
      const page = await list(`category=${shop.slug}&limit=2&sort=price_asc`);
      const response = await app.inject({
        method: 'GET',
        url: `/store/products?category=${shop.slug}&sort=newest&cursor=${page.nextCursor ?? ''}`,
      });
      expect(response.statusCode).toBe(400);
      expect(problemDetailsSchema.parse(response.json()).code).toBe('validation_error');
    });

    it('refuses a tampered cursor with numbers its query cannot hold (#102)', async () => {
      const tampered = [
        {
          sort: 'price_asc',
          id: '0196a3b0-0000-7000-8000-000000000001',
          inStock: true,
          price: 3_000_000_000,
        },
        // From before #779: it does not say in which part of the list the page ended.
        { sort: 'newest', id: '0196a3b0-0000-7000-8000-000000000001' },
        { sort: 'relevance', id: '0196a3b0-0000-7000-8000-000000000001', rank: '1'.repeat(40) },
      ];
      for (const keys of tampered) {
        const cursor = Buffer.from(JSON.stringify(keys)).toString('base64url');
        const response = await app.inject({
          method: 'GET',
          url: `/store/products?sort=${keys.sort}&q=lamp&cursor=${cursor}`,
        });
        expect(response.statusCode).toBe(400);
        expect(validationProblemSchema.parse(response.json()).errors).toEqual([
          { in: 'query', pointer: '/cursor', code: 'invalid_cursor', detail: 'Invalid cursor' },
        ]);
      }
    });

    it('accepts whole numbers in the query only as plain digits (#102)', async () => {
      for (const query of ['limit=0x10', 'limit=1e1', 'limit=%205', 'minPrice=', 'maxPrice=-1']) {
        const response = await app.inject({ method: 'GET', url: `/store/products?${query}` });
        expect(response.statusCode, query).toBe(400);
      }
      expect((await list('limit=5&minPrice=0')).items.length).toBeLessThanOrEqual(5);
      // Within the integer column, or the query would reach Postgres and fail with 500 (#128).
      const tooBig = await app.inject({
        method: 'GET',
        url: '/store/products?maxPrice=2147483648',
      });
      expect(tooBig.statusCode).toBe(400);
      expect((await list('maxPrice=2147483647')).items).toBeDefined();
    });

    it('refuses an inverted price range at minPrice instead of answering an empty page (#128)', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/store/products?minPrice=5000&maxPrice=1000',
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({
        code: 'validation_error',
        errors: [{ in: 'query', pointer: '/minPrice', code: 'custom' }],
      });
    });
  });

  describe('fabric sold by length (ADR 0032)', () => {
    /** An active fabric at a price per metre, with `stock` 10 cm steps of it. */
    async function newFabric(categoryId: string, pricePerMetre: number, stock: number) {
      const response = await admin('POST', '/admin/products', {
        categoryId,
        name: { uk: unique('Льон') },
        status: 'active',
        variants: [
          {
            measure: 'length',
            sku: unique('FAB'),
            pricePerMetre: { amount: pricePerMetre, currency: 'UAH' },
          },
        ],
      });
      const product = adminProductSchema.parse(response.json());
      await admin('PUT', `/admin/variants/${product.variants[0]?.id ?? ''}/stock`, {
        available: stock,
        version: 1,
        reason: 'received',
      });
      return product;
    }

    it('lists fabric by its price per metre and pieces by theirs', async () => {
      const cat = await newCategory(unique('Тканини'), undefined, null);
      const cloth = await newFabric(cat.id, 24_550, 50);
      const shirt = await newProduct(cat.id, [30_000], { stock: 1 });
      const page = await list(`category=${cat.slug}&sort=price_asc`);
      expect(page.items.map((item) => [item.id, item.measure, item.priceFrom.amount])).toEqual([
        [cloth.id, 'length', 24_550],
        [shirt.id, 'piece', 30_000],
      ]);
    });

    it('filters fabric by the price per metre, not the stored price per 10 cm', async () => {
      const cat = await newCategory(unique('Тканини'), undefined, null);
      const cloth = await newFabric(cat.id, 24_550, 50);
      const perMetre = await list(`category=${cat.slug}&minPrice=24000&maxPrice=25000`);
      expect(perMetre.items.map((item) => item.id)).toEqual([cloth.id]);
      const perStep = await list(`category=${cat.slug}&maxPrice=3000`);
      expect(perStep.items).toEqual([]);
    });

    it('counts fabric in stock only while one minimum cut is left', async () => {
      const cat = await newCategory(unique('Тканини'), undefined, null);
      const remnant = await newFabric(cat.id, 10_000, 4);
      const cut = await newFabric(cat.id, 10_000, 5);
      const page = await list(`category=${cat.slug}`);
      expect(Object.fromEntries(page.items.map((item) => [item.id, item.inStock]))).toEqual({
        [remnant.id]: false,
        [cut.id]: true,
      });
      const inStock = await list(`category=${cat.slug}&inStock=true`);
      expect(inStock.items.map((item) => item.id)).toEqual([cut.id]);

      const response = await app.inject({ method: 'GET', url: `/store/products/${remnant.slug}` });
      expect(productDetailSchema.parse(response.json()).variants[0]?.inStock).toBe(false);
    });

    it("shows a fabric variant's measure, minimum, step and price per metre on its page", async () => {
      const cat = await newCategory(unique('Тканини'), undefined, null);
      const cloth = await newFabric(cat.id, 24_550, 50);
      const response = await app.inject({ method: 'GET', url: `/store/products/${cloth.slug}` });
      expect(productDetailSchema.parse(response.json()).variants[0]).toMatchObject({
        measure: 'length',
        price: { amount: 2455, currency: 'UAH' },
        pricePerMetre: { amount: 24_550, currency: 'UAH' },
        minQuantity: 5,
        quantityStep: 1,
        inStock: true,
      });
    });
  });

  describe('filters, counts and totals (ADR 0033)', () => {
    let slug: string;
    const ids: Record<'linen' | 'cotton' | 'mixed' | 'shirt' | 'bare', string> = {
      linen: '',
      cotton: '',
      mixed: '',
      shirt: '',
      bare: '',
    };

    function fabric(colors: readonly [string[], string | null][]) {
      return colors.map(([colorFamilies, swatchHex], index) => ({
        measure: 'length',
        sku: unique('FAB'),
        pricePerMetre: { amount: 20_000, currency: 'UAH' },
        attributes: { color: String(index) },
        colorFamilies,
        swatchHex,
      }));
    }

    async function create(details: unknown, variants: unknown[], stock: number) {
      const response = await admin('POST', '/admin/products', {
        categoryId: (await newCategoryOnce()).id,
        name: { uk: unique('Тканина') },
        status: 'active',
        details,
        variants,
      });
      expect(response.statusCode).toBe(201);
      const product = adminProductSchema.parse(response.json());
      if (stock > 0) {
        await admin('PUT', `/admin/variants/${product.variants[0]?.id ?? ''}/stock`, {
          available: stock,
          version: 1,
          reason: 'received',
        });
      }
      return product.id;
    }

    let shared: { id: string; slug: string } | undefined;
    async function newCategoryOnce() {
      shared ??= await newCategory(unique('Тканини'), undefined, null);
      return shared;
    }

    async function facets(query: string) {
      const response = await app.inject({ method: 'GET', url: `/store/facets?${query}` });
      expect(response.statusCode).toBe(200);
      return storeProductFacetsSchema.parse(response.json());
    }

    const counts = (options: readonly { value: string; count: number }[]) =>
      Object.fromEntries(
        options.filter((option) => option.count > 0).map((o) => [o.value, o.count]),
      );

    async function found(query: string): Promise<string[]> {
      return (await list(`category=${slug}&${query}`)).items.map((item) => item.id).sort();
    }

    beforeAll(async () => {
      ids.linen = await create(
        {
          composition: [{ fibre: 'linen', percent: 100 }],
          widthCm: 150,
          densityGsm: 185,
          pattern: 'plain',
        },
        fabric([[['beige'], '#cbb994']]),
        50,
      );
      ids.cotton = await create(
        {
          composition: [
            { fibre: 'elastane', percent: 5 },
            { fibre: 'cotton', percent: 95 },
          ],
          widthCm: 180,
          densityGsm: 160,
          pattern: 'dots',
        },
        fabric([
          [['blue', 'white'], '#24324f'],
          [['white'], '#f4f1ea'],
          [['white'], '#f4f1ea'],
        ]),
        50,
      );
      ids.mixed = await create(
        {
          composition: [
            { fibre: 'linen', percent: 55 },
            { fibre: 'cotton', percent: 45 },
          ],
          widthCm: 220,
          densityGsm: 110,
          pattern: 'stripes',
        },
        fabric([[['blue'], null]]),
        0,
      );
      ids.shirt = await create(
        { composition: [{ fibre: 'cotton', percent: 100 }], pattern: 'plain' },
        [
          {
            sku: unique('TEE'),
            price: { amount: 45_000, currency: 'UAH' },
            colorFamilies: ['black'],
          },
        ],
        3,
      );
      ids.bare = await create(null, fabric([[[], null]]), 50);
      slug = (await newCategoryOnce()).slug;
    });

    it('filters by fibre group, colour, pattern, width and density; values in a group match any', async () => {
      const sorted = (...keys: (keyof typeof ids)[]) => keys.map((key) => ids[key]).sort();
      expect(await found('fibre=linen')).toEqual(sorted('linen'));
      expect(await found('fibre=cotton&fibre=mixed')).toEqual(sorted('cotton', 'mixed', 'shirt'));
      expect(await found('color=white')).toEqual(sorted('cotton'));
      expect(await found('color=blue')).toEqual(sorted('cotton', 'mixed'));
      expect(await found('pattern=plain')).toEqual(sorted('linen', 'shirt'));
      // Under 150 cm / 150–200 / over 200; light under 120 g/m² / 120–199 / from 200.
      expect(await found('width=narrow')).toEqual([]);
      expect(await found('width=medium')).toEqual(sorted('linen', 'cotton'));
      expect(await found('width=wide')).toEqual(sorted('mixed'));
      expect(await found('density=light&density=heavy')).toEqual(sorted('mixed'));
      expect(await found('density=medium')).toEqual(sorted('linen', 'cotton'));
      // Groups combine.
      expect(await found('fibre=cotton&color=blue')).toEqual(sorted('cotton'));
      expect(await found('color=blue&inStock=true')).toEqual(sorted('cotton'));
    });

    it('with "in stock", finds and counts only the colours that are (#425 N14)', async () => {
      // `cotton` has stock of its first variant only: the blue and white one.
      const twoColours = await create(
        null,
        fabric([
          [['green'], null],
          [['red'], null],
        ]),
        50,
      );
      // Less red than one minimum cut is none.
      await database.pool.query(
        `UPDATE stock_levels SET on_hand = v.min_quantity - 1 FROM product_variants v
         WHERE v.id = variant_id AND v.product_id = $1 AND 'red' = ANY(v.color_families)`,
        [twoColours],
      );

      expect(await found('color=red')).toEqual([twoColours]);
      expect(await found('color=red&inStock=true')).toEqual([]);
      expect(await found('color=green&inStock=true')).toEqual([twoColours]);
      expect(counts((await facets(`category=${slug}&inStock=true`)).color)).toEqual({
        beige: 1,
        blue: 1,
        white: 1,
        black: 1,
        green: 1,
      });
      expect(counts((await facets(`category=${slug}`)).color)).toMatchObject({ red: 1 });
      await admin('DELETE', `/admin/products/${twoColours}?version=1`);
    });

    it('puts the composition, width and colour shades on the cards', async () => {
      const cards = new Map((await list(`category=${slug}`)).items.map((item) => [item.id, item]));
      expect(cards.get(ids.cotton)).toMatchObject({
        composition: [
          { fibre: 'cotton', percent: 95 },
          { fibre: 'elastane', percent: 5 },
        ],
        widthCm: 180,
        swatches: ['#24324f', '#f4f1ea'],
      });
      expect(cards.get(ids.bare)).toMatchObject({ composition: [], widthCm: null, swatches: [] });
      expect(cards.get(ids.shirt)).toMatchObject({ widthCm: null, swatches: [] });
    });

    it('gives the total across pages, with the filters', async () => {
      const first = await list(`category=${slug}&limit=2`);
      expect(first.total).toBe(5);
      const second = await list(`category=${slug}&limit=2&cursor=${first.nextCursor ?? ''}`);
      expect(second.total).toBe(5);
      expect((await list(`category=${slug}&color=blue&limit=1`)).total).toBe(2);
    });

    it('leaves drafts and products without variants out of the total, as out of the list (#792)', async () => {
      const category = await newCategory(unique('Тканини'), undefined, null);
      const add = async (status: string) => {
        const response = await admin('POST', '/admin/products', {
          categoryId: category.id,
          name: { uk: unique('Тканина') },
          status,
          variants: fabric([[[], null]]),
        });
        return adminProductSchema.parse(response.json());
      };
      const shown = await add('active');
      await add('draft');
      const bare = await add('active');
      await database.db
        .update(productVariants)
        .set({ deletedAt: new Date() })
        .where(eq(productVariants.productId, bare.id));
      const found = await list(`category=${category.slug}`);
      expect(found.items.map(({ id }) => id)).toEqual([shown.id]);
      expect(found.total).toBe(1);
    });

    it("counts each option with every filter but its own group's", async () => {
      const all = await facets(`category=${slug}`);
      expect(all.total).toBe(5);
      expect(counts(all.fibre)).toEqual({ linen: 1, cotton: 2, mixed: 1 });
      expect(counts(all.color)).toEqual({ beige: 1, blue: 2, white: 1, black: 1 });
      expect(counts(all.pattern)).toEqual({ plain: 2, dots: 1, stripes: 1 });
      expect(counts(all.width)).toEqual({ medium: 2, wide: 1 });
      expect(counts(all.density)).toEqual({ light: 1, medium: 2 });
      // Pieces and fabric in the category, before any filter (#381).
      expect(counts(all.measure)).toEqual({ length: 4, piece: 1 });
      // Every option is there, in the filter order, zeros included.
      expect(all.fibre.map((option) => option.value).slice(0, 3)).toEqual([
        'cotton',
        'linen',
        'viscose',
      ]);

      const linen = await facets(`category=${slug}&fibre=linen`);
      expect(linen.total).toBe(1);
      // Ticking Льон leaves the other fibres' counts as they were...
      expect(counts(linen.fibre)).toEqual({ linen: 1, cotton: 2, mixed: 1 });
      // ...and narrows every other group to linen.
      expect(counts(linen.color)).toEqual({ beige: 1 });
      expect(counts(linen.width)).toEqual({ medium: 1 });
      expect(counts(linen.measure)).toEqual({ length: 4, piece: 1 });

      const inStockBlue = await facets(`category=${slug}&inStock=true&color=blue`);
      expect(inStockBlue.total).toBe(1);
      expect(counts(inStockBlue.color)).toEqual({ beige: 1, blue: 1, white: 1, black: 1 });
      expect(counts(inStockBlue.fibre)).toEqual({ cotton: 1 });
    });

    it('refuses unknown values, and paging or sorting on the counts', async () => {
      for (const url of [
        `/store/products?category=${slug}&fibre=hemp`,
        `/store/products?category=${slug}&width=huge`,
        `/store/facets?category=${slug}&sort=newest`,
        `/store/facets?category=${slug}&limit=2`,
        `/store/facets?minPrice=5000&maxPrice=1000`,
      ]) {
        expect((await app.inject({ method: 'GET', url })).statusCode, url).toBe(400);
      }
      const missing = await app.inject({ method: 'GET', url: '/store/facets?category=no-such' });
      expect(missing.statusCode).toBe(404);
    });
  });
});
