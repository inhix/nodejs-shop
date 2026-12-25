import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { storeSuggestionsSchema, validationProblemSchema } from '@shop/contracts';
import type { StoreSuggestions } from '@shop/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { categories, products, productVariants } from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { stockLevels } from '../../src/inventory/inventory.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

describe('search suggestions (#395, real Postgres)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;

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

    const clothes = await category('Одяг', 'odiah');
    const shirts = await category('Лляні сорочки', 'lliani-sorochky', clothes);
    const fabrics = await category('Тканини', 'tkanyny');
    const linen = await category('Льон', 'lon', fabrics, 'Linen');
    await category('Льон порожній', 'lon-porozhnii', fabrics);
    await category('Льон видалений', 'lon-vydalenyi', fabrics, undefined, true);

    await product(linen, 'Льон небілений', { fabric: true, price: 2_455, stock: 100 });
    // Newer, and as good a match: only stock puts it after the others.
    await product(linen, 'Льон синій', { fabric: true, price: 3_000, stock: 100 });
    await product(linen, 'Льон чорний', { fabric: true, price: 1_000, stock: 0 });
    await product(linen, 'Льон чернетка', { fabric: true, price: 1_000, status: 'draft' });
    await product(linen, 'Льон знятий', { fabric: true, price: 1_000, deleted: true });
    await product(shirts, 'Сорочка лляна', { price: 90_000, stock: 5 });
    for (let index = 0; index < 5; index += 1) {
      const id = await category(`Бавовна ${String(index)}`, `bavovna-${String(index)}`, fabrics);
      await product(id, `Бавовна ${String(index)}`, { fabric: true, price: 1_000, stock: 100 });
    }
    const threads = await category('Нитки для бавовни', 'nytky');
    await product(threads, 'Котушка', { price: 4_000, stock: 5 });
  });

  afterAll(async () => {
    await app.close();
    await database.stop();
  });

  let sortOrder = 0;
  async function category(
    uk: string,
    slug: string,
    parentId: string | null = null,
    en?: string,
    deleted = false,
  ): Promise<string> {
    // Counts down, so menu order alone never gives the order a test expects.
    sortOrder -= 1;
    const [row] = await database.db
      .insert(categories)
      .values({
        name: en === undefined ? { uk } : { uk, en },
        slug,
        parentId,
        sortOrder: sortOrder + 100,
        deletedAt: deleted ? new Date() : null,
      })
      .returning({ id: categories.id });
    return row?.id ?? '';
  }

  async function product(
    categoryId: string,
    uk: string,
    options: {
      price: number;
      fabric?: boolean;
      stock?: number;
      status?: 'draft' | 'active';
      deleted?: boolean;
    },
  ): Promise<void> {
    const [row] = await database.db
      .insert(products)
      .values({
        categoryId,
        name: { uk },
        slug: `p-${randomUUID()}`,
        status: options.status ?? 'active',
        deletedAt: options.deleted === true ? new Date() : null,
      })
      .returning({ id: products.id });
    const [variant] = await database.db
      .insert(productVariants)
      .values({
        productId: row?.id ?? '',
        sku: `SKU-${randomUUID()}`,
        priceAmount: options.price,
        currency: 'UAH',
        attributes: {},
        ...(options.fabric === true && {
          measure: 'length' as const,
          minQuantity: 5,
          quantityStep: 1,
        }),
      })
      .returning({ id: productVariants.id });
    await database.db
      .insert(stockLevels)
      .values({ variantId: variant?.id ?? '', onHand: options.stock ?? 0 });
  }

  async function suggest(q: string, locale = 'uk'): Promise<StoreSuggestions> {
    const response = await app.inject({
      method: 'GET',
      url: `/store/suggestions?q=${encodeURIComponent(q)}&locale=${locale}`,
    });
    expect(response.statusCode).toBe(200);
    return storeSuggestionsSchema.parse(response.json());
  }
  const names = (items: readonly { name: string }[]) => items.map((item) => item.name);

  it('finds visible products by the start of a word, those out of stock last', async () => {
    const { products: found } = await suggest('льо');
    expect(names(found)).toEqual(['Льон синій', 'Льон небілений', 'Льон чорний']);
    expect(found.map((item) => item.inStock)).toEqual([true, true, false]);
    // Per metre, though stored per 10 cm.
    expect(found[1]?.priceFrom).toEqual({ amount: 24_550, currency: 'UAH' });
  });

  it('finds categories at any level with their totals, never empty or deleted ones', async () => {
    const { categories: found } = await suggest('льо');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      name: 'Льон',
      slug: 'lon',
      productCount: 3,
      measure: 'length',
      // Not 10_000, the black one's: it is sold out (#432 Q9).
      priceFrom: { amount: 24_550, currency: 'UAH' },
    });
  });

  it('counts a parent category with everything below it', async () => {
    expect((await suggest('ткан')).categories).toMatchObject([
      { name: 'Тканини', productCount: 8 },
    ]);
  });

  it('answers at most 3 categories and 4 products, fabric categories first', async () => {
    const { categories: found, products: items } = await suggest('бавов');
    expect(names(found)).toEqual(['Бавовна 4', 'Бавовна 3', 'Бавовна 2']);
    expect(items).toHaveLength(4);
  });

  it('puts a category named by the word before one found as a typo', async () => {
    // «Бавовна …» only looks like the word, and would come first as fabric.
    const found = names((await suggest('бавовни')).categories);
    expect(found).toEqual(['Нитки для бавовни', 'Бавовна 4', 'Бавовна 3']);
  });

  it('forgives a typo, and finds English names and Latin letters', async () => {
    expect(names((await suggest('бавовнна')).categories)).toContain('Бавовна 4');
    expect(names((await suggest('бавовнна')).products)).toContain('Бавовна 4');
    expect(names((await suggest('lin', 'en')).categories)).toEqual(['Linen']);
    expect(names((await suggest('lon')).categories)).toContain('Льон');
  });

  it('fills up with the best sold-out products only when too few are in stock (#548)', async () => {
    const id = await category('Оксамит', 'oksamyt-548');
    const add = (name: string, stock: number) =>
      product(id, name, { fabric: true, price: 1_000, stock });
    await add('Велюр у наявності 1', 100);
    await add('Велюр у наявності 2', 100);
    // Newer, so ranked before those in stock.
    for (let index = 1; index <= 6; index += 1) await add(`Велюр розпроданий ${String(index)}`, 0);
    const names = (await suggest('велюр')).products.map((item) => item.name);
    expect(names).toEqual([
      'Велюр у наявності 2',
      'Велюр у наявності 1',
      'Велюр розпроданий 6',
      'Велюр розпроданий 5',
    ]);
  });

  it('answers empty lists when nothing matches, or the text has no words', async () => {
    for (const q of ['щщщщ', '--', ':*', "'&|!"]) {
      expect(await suggest(q), q).toEqual({ searches: [], categories: [], products: [] });
    }
  });

  it.each(['', 'q=', 'q=%20%D0%BB%20', `q=${'a'.repeat(101)}`, 'q=lon&limit=9'])(
    'refuses "%s" with 400',
    async (query) => {
      const response = await app.inject({ method: 'GET', url: `/store/suggestions?${query}` });
      expect(response.statusCode).toBe(400);
      expect(validationProblemSchema.parse(response.json()).code).toBe('validation_error');
    },
  );
});
