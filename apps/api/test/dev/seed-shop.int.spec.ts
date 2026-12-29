import { DeleteBucketCommand } from '@aws-sdk/client-s3';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { storeCategoryListSchema, storeProductListSchema } from '@shop/contracts';
import { count } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { AdminCategoriesService } from '../../src/catalog/admin-categories.service.js';
import { AdminProductsService } from '../../src/catalog/admin-products.service.js';
import { categories, products } from '../../src/catalog/catalog.schema.js';
import { shopDay } from '../../src/catalog/sale-price.js';
import { parseConfig } from '../../src/config/config.js';
import { fillShop, SeedRefusedError } from '../../src/dev/test-shop/fill-shop.js';
import { makeShop } from '../../src/dev/test-shop/make-shop.js';
import { AdminImagesService } from '../../src/catalog/admin-images.service.js';
import { OBJECT_STORAGE } from '../../src/platform/storage/object-storage.js';
import type { ObjectStorage } from '../../src/platform/storage/object-storage.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { startStorage } from '../support/storage.js';
import type { TestStorage } from '../support/storage.js';

describe('pnpm seed:shop (real Postgres and storage, #781)', () => {
  let database: MigratedDatabase;
  let storage: TestStorage;
  let app: NestFastifyApplication;
  const shop = makeShop({ count: 60, today: shopDay() });
  const fill = (into = app) =>
    fillShop(shop, {
      categories: into.get(AdminCategoriesService, { strict: false }),
      products: into.get(AdminProductsService, { strict: false }),
      photos: {
        images: into.get(AdminImagesService, { strict: false }),
        storage: into.get<ObjectStorage>(OBJECT_STORAGE, { strict: false }),
      },
    });

  beforeAll(async () => {
    [database, storage] = await Promise.all([createTestDatabase(), startStorage()]);
    // As on a first run: storage is up, but nobody has made the bucket yet.
    await storage.client.send(new DeleteBucketCommand({ Bucket: storage.bucket }));
    app = await createApp(
      parseConfig({
        ...storage.settings,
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
    await Promise.all([database.stop(), storage.stop()]);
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

  it('shows the photos it drew, for products and categories', async () => {
    const listed = await app.inject({ url: '/store/products?limit=100' });
    const { items } = storeProductListSchema.parse(listed.json());
    const active = shop.products.filter(({ request }) => request.status === 'active');
    const withPhoto = active.filter(({ photos }) => photos.length > 0);
    expect(new Set(items.filter(({ image }) => image !== null).map(({ name }) => name))).toEqual(
      new Set(withPhoto.map(({ request }) => request.name.uk)),
    );
    const response = await app.inject({ url: '/store/categories' });
    const { items: shown } = storeCategoryListSchema.parse(response.json());
    const urls = [
      ...items.slice(0, 5).flatMap(({ image }) => image?.url ?? []),
      ...shown.flatMap(({ imageUrl }) => imageUrl ?? []),
    ];
    expect(urls.length).toBeGreaterThan(shop.categories.length);
    for (const url of urls) {
      const file = await fetch(url);
      expect([file.status, file.headers.get('content-type')]).toEqual([200, 'image/webp']);
    }
  });

  it('refuses a shop that has something in it, and changes nothing', async () => {
    await expect(fill()).rejects.toThrow(SeedRefusedError);
    const [row] = await database.db.select({ total: count() }).from(products);
    expect(row?.total).toBe(60);
  });

  it('refuses photo storage that another shop uses, before making anything', async () => {
    const other = await createTestDatabase();
    const otherApp = await createApp(
      parseConfig({
        ...storage.settings,
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        DATABASE_URL: other.url,
        REDIS_URL: 'redis://127.0.0.1:1',
      }),
    );
    try {
      await expect(fill(otherApp)).rejects.toThrow(/already has photos/);
      const [row] = await other.db.select({ total: count() }).from(categories);
      expect(row?.total).toBe(0);
    } finally {
      await otherApp.close();
      await other.stop();
    }
  });
});
