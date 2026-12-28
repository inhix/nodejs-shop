import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  adminCategorySchema,
  adminProductSchema,
  problemDetailsSchema,
  sessionSchema,
  storeProductListSchema,
} from '@shop/contracts';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { products } from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { pastSecondFactor } from '../support/second-factor.js';

const PASSWORD = 'correct horse battery staple';

interface Seed {
  readonly key: string;
  readonly uk: string;
  readonly en?: string;
  readonly ru?: string;
  readonly description?: string;
  readonly sku?: string;
  readonly price: number;
  readonly status?: 'draft' | 'active';
}

/** The catalog every test below searches. Slugs come from the Ukrainian names. */
const SEEDS: readonly Seed[] = [
  {
    key: 'black',
    uk: 'Чорна сукня',
    en: 'Black dress',
    description: 'Вечірня, з шовку',
    price: 2_500,
  },
  { key: 'white', uk: 'Біла сукня', en: 'White dress', ru: 'Белое платье', price: 1_900 },
  {
    key: 'lamp',
    uk: 'Настільна лампа',
    en: 'Desk lamp',
    description: 'Світить на дві сукні',
    price: 900,
  },
  { key: 'shoes', uk: 'Кросівки Runner', sku: 'RUN-42-BLK', price: 3_200 },
  { key: 'cafe', uk: 'Столик', en: 'Café table', price: 4_000 },
  { key: 'draft', uk: 'Сукня чернетка', price: 1_000, status: 'draft' },
  // Its SKU starts with the word another product is named after.
  { key: 'stand', uk: 'Підставка', sku: 'LAMP-STAND-01', price: 300 },
  // A decimal Postgres stores as one word, and the Ukrainian apostrophe (U+02BC) (#107).
  { key: 'cable', uk: 'Кабель 1.5 м', price: 150 },
  { key: 'ball', uk: 'Мʼяч футбольний', price: 700 },
];

describe('storefront search (real Postgres)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let category: string;
  let categoryId: string;
  let staffHeaders: Record<string, string>;
  const ids = new Map<string, string>();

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

    const email = 'search-staff@example.com';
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
    const headers = {
      authorization: `Bearer ${await pastSecondFactor(database.db, sessionSchema.parse(login.json()).token)}`,
    };
    staffHeaders = headers;

    const created = await app.inject({
      method: 'POST',
      url: '/admin/categories',
      headers,
      payload: { name: { uk: 'Пошук' } },
    });
    category = adminCategorySchema.parse(created.json()).slug;
    categoryId = adminCategorySchema.parse(created.json()).id;

    for (const [index, seed] of SEEDS.entries()) {
      const response = await app.inject({
        method: 'POST',
        url: '/admin/products',
        headers,
        payload: {
          categoryId,
          // `undefined` is left out of the JSON.
          name: { uk: seed.uk, en: seed.en, ru: seed.ru },
          ...(seed.description !== undefined && { description: { uk: seed.description } }),
          status: seed.status ?? 'active',
          variants: [
            {
              sku: seed.sku ?? `SEARCH-${String(index)}`,
              price: { amount: seed.price, currency: 'UAH' },
              attributes: {},
            },
          ],
        },
      });
      ids.set(seed.key, adminProductSchema.parse(response.json()).id);
    }
  });

  afterAll(async () => {
    await app.close();
    await database.stop();
  });

  /** Keys of the products a search returns, in order. */
  async function search(query: string): Promise<string[]> {
    const response = await app.inject({
      method: 'GET',
      url: `/store/products?category=${category}&${query}`,
    });
    expect(response.statusCode).toBe(200);
    const byId = new Map([...ids].map(([key, id]) => [id, key]));
    return storeProductListSchema
      .parse(response.json())
      .items.map((item) => byId.get(item.id) ?? item.id);
  }

  function q(text: string): string {
    return `q=${encodeURIComponent(text)}`;
  }

  it('finds words by their start, name matches before description matches', async () => {
    const results = await search(q('сукн'));
    expect(results.slice(0, 2).toSorted()).toEqual(['black', 'white']);
    expect(results).toContain('lamp');
  });

  it('finds other word endings and typos, which Postgres cannot stem in Ukrainian', async () => {
    expect((await search(q('сукні'))).toSorted()).toEqual(
      expect.arrayContaining(['black', 'white']),
    );
    expect((await search(q('сукя'))).toSorted()).toEqual(
      expect.arrayContaining(['black', 'white']),
    );
  });

  it('puts the product with every query word first', async () => {
    expect((await search(q('чорна сукня')))[0]).toBe('black');
  });

  it('searches English names, without accents too', async () => {
    expect((await search(q('dress'))).toSorted()).toEqual(['black', 'white']);
    expect(await search(q('cafe'))).toEqual(['cafe']);
    // Typo matching alone would also find «cafe» (it scores 0.6 against «café»), so check that
    // the stored search text itself is unaccented.
    const [row] = await database.db
      .select({ searchName: products.searchName, searchVector: products.searchVector })
      .from(products)
      .where(eq(products.id, ids.get('cafe') ?? ''));
    expect(row?.searchName).toContain('cafe');
    expect(row?.searchName).not.toContain('café');
    expect(row?.searchVector).toContain("'cafe'");
  });

  it('searches Russian names, with typos, and answers in Russian or else Ukrainian (#729)', async () => {
    expect(await search(q('платье'))).toEqual(['white']);
    expect(await search(q('бел плат'))).toEqual(['white']);
    expect(await search(q('плате'))).toEqual(['white']);
    const response = await app.inject({
      method: 'GET',
      url: `/store/products?category=${category}&locale=ru&limit=100`,
    });
    const names = storeProductListSchema.parse(response.json()).items.map(({ name }) => name);
    expect(names).toEqual(expect.arrayContaining(['Белое платье', 'Чорна сукня']));
  });

  it('finds Ukrainian products from Latin letters, through the transliterated slug', async () => {
    expect((await search(q('suknia'))).toSorted()).toEqual(
      expect.arrayContaining(['black', 'white']),
    );
    expect((await search(q('sukniya'))).toSorted()).toEqual(
      expect.arrayContaining(['black', 'white']),
    );
  });

  it('ranks a SKU match first, case-insensitively', async () => {
    expect((await search(q('run-42')))[0]).toBe('shoes');
    expect((await search(q('RUN-42-BLK')))[0]).toBe('shoes');
    // "lamp" is the start of one SKU and a word of another product's name: the SKU wins.
    expect(await search(q('lamp'))).toEqual(['stand', 'lamp']);
  });

  it('does not guess at very short queries', async () => {
    expect(await search(q('ак'))).toEqual([]);
  });

  it('never matches products customers cannot see', async () => {
    expect(await search(q('чернетка'))).toEqual([]);
    expect(await search(q('сукн'))).not.toContain('draft');
  });

  it('combines with filters and other sorts', async () => {
    expect(await search(`${q('сукня')}&maxPrice=2000`)).toEqual(['white']);
    expect(await search(`${q('dress')}&sort=price_asc`)).toEqual(['white', 'black']);
  });

  it('pages by relevance without gaps or repeats', async () => {
    const all = await search(`${q('сукн')}&limit=100`);
    const paged: string[] = [];
    let cursor: string | null = null;
    do {
      const response = await app.inject({
        method: 'GET',
        url: `/store/products?category=${category}&${q('сукн')}&limit=1${cursor === null ? '' : `&cursor=${cursor}`}`,
      });
      const page = storeProductListSchema.parse(response.json());
      paged.push(
        ...page.items.map((item) => [...ids].find(([, id]) => id === item.id)?.[0] ?? item.id),
      );
      cursor = page.nextCursor;
    } while (cursor !== null);
    expect(paged).toEqual(all);
  });

  it('answers every query, whatever characters it holds (#107)', async () => {
    // Each used to turn into tsquery syntax after unaccent and answer 500. URLs and paths keep
    // `:` inside one word (`shop.ua/x:1`), which is why words are quoted.
    for (const text of [
      'труба 1½',
      '⑴',
      'ʼa',
      'aːb',
      "it's",
      'back\\slash',
      '!!!',
      '&|:*()',
      'shop.ua/x:1',
      '/tmp/a:b',
    ]) {
      const response = await app.inject({
        method: 'GET',
        url: `/store/products?category=${category}&${q(text)}`,
      });
      expect(response.statusCode, text).toBe(200);
    }
  });

  it('finds decimals and words with an apostrophe (#107)', async () => {
    expect(await search(q('1.5'))).toEqual(['cable']);
    expect(await search(q('2.5'))).toEqual([]);
    expect(await search(q('мʼяч'))).toContain('ball');
    expect(await search(q("м'яч"))).toContain('ball');
  });

  it('matches accented query text against unaccented names', async () => {
    expect(await search(q('café'))).toEqual(['cafe']);
  });

  it("never matches a deleted variant's SKU (#107)", async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/admin/products',
      headers: staffHeaders,
      payload: {
        categoryId,
        name: { uk: 'Ліхтар' },
        status: 'active',
        variants: [
          {
            sku: 'TORCH-KEPT-1',
            price: { amount: 500, currency: 'UAH' },
            attributes: { color: 'black' },
          },
          { sku: 'GONE-77', price: { amount: 500, currency: 'UAH' }, attributes: { color: 'red' } },
        ],
      },
    });
    const product = adminProductSchema.parse(created.json());
    const gone = product.variants.find((variant) => variant.sku === 'GONE-77');
    expect(await search(q('gone-77'))).toEqual([product.id]);
    const deleted = await app.inject({
      method: 'DELETE',
      url: `/admin/variants/${gone?.id ?? ''}?version=${String(gone?.version ?? 0)}`,
      headers: staffHeaders,
    });
    expect(deleted.statusCode).toBe(204);
    expect(await search(q('gone-77'))).toEqual([]);
    expect(await search(q('torch-kept'))).toEqual([product.id]);
  });

  it('refuses sorting by relevance without a query', async () => {
    const response = await app.inject({ method: 'GET', url: '/store/products?sort=relevance' });
    expect(response.statusCode).toBe(400);
    expect(problemDetailsSchema.parse(response.json()).code).toBe('validation_error');
  });
});
