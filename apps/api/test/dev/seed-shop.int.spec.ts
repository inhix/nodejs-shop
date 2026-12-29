import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { storeCategoryListSchema, storeProductListSchema } from '@shop/contracts';
import { count } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { AdminCategoriesService } from '../../src/catalog/admin-categories.service.js';
import { AdminProductsService } from '../../src/catalog/admin-products.service.js';
import { products } from '../../src/catalog/catalog.schema.js';
import { shopDay } from '../../src/catalog/sale-price.js';
import { parseConfig } from '../../src/config/config.js';
import { fillShop, ShopNotEmptyError } from '../../src/dev/test-shop/fill-shop.js';
import { makeShop } from '../../src/dev/test-shop/make-shop.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

describe('pnpm seed:shop (real Postgres, #781)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  const shop = makeShop({ count: 60, today: shopDay() });
  const fill = () =>
    fillShop(shop, {
      categories: app.get(AdminCategoriesService, { strict: false }),
      products: app.get(AdminProductsService, { strict: false }),
    });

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
    await fill();
  });

  afterAll(async () => {
    await app.close();
    await database.stop();
  });

  it('shows customers what is on sale, with its stock and its prices', async () => {
    const response = await app.inject({ url: '/store/products?limit=100' });
    const { items } = storeProductListSchema.parse(response.json());
    const active = shop.products.filter(({ request }) => request.status === 'active');
    expect(new Set(items.map(({ name }) => name))).toEqual(
      new Set(active.map(({ request }) => request.name.uk)),
    );
    const inStock = active.filter(({ stock }) => stock.some((amount) => amount > 0));
    expect(new Set(items.filter((item) => item.inStock).map(({ name }) => name))).toEqual(
      new Set(inStock.map(({ request }) => request.name.uk)),
    );
  });

  it('puts the categories in their tree', async () => {
    const response = await app.inject({ url: '/store/categories' });
    const { items } = storeCategoryListSchema.parse(response.json());
    const slugOf = new Map(items.map(({ id, slug }) => [id, slug]));
    expect(
      items.map(({ slug, parentId }) => [slug, parentId === null ? null : slugOf.get(parentId)]),
    ).toEqual(
      expect.arrayContaining(shop.categories.map(({ parent, request }) => [request.slug, parent])),
    );
  });

  it('refuses a shop that has something in it, and changes nothing', async () => {
    await expect(fill()).rejects.toThrow(ShopNotEmptyError);
    const [row] = await database.db.select({ total: count() }).from(products);
    expect(row?.total).toBe(60);
  });
});
