import { DeleteBucketCommand } from '@aws-sdk/client-s3';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  sessionSchema,
  orderListSchema,
  storeCategoryListSchema,
  storeContactDetailsSchema,
  storeContactLinksSchema,
  storeInfoLineSchema,
  storeProductListSchema,
} from '@shop/contracts';
import { count, eq, like, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { AdminCategoriesService } from '../../src/catalog/admin-categories.service.js';
import { AdminProductsService } from '../../src/catalog/admin-products.service.js';
import { categories, products } from '../../src/catalog/catalog.schema.js';
import { shopDay } from '../../src/catalog/sale-price.js';
import { CatalogService } from '../../src/catalog/catalog.service.js';
import { InventoryService } from '../../src/inventory/inventory.service.js';
import { ShippingService } from '../../src/shipping/shipping.service.js';
import { AdminDiscountCodesService } from '../../src/checkout/admin-discount-codes.service.js';
import { discountCodes } from '../../src/checkout/checkout.schema.js';
import { DiscountsService } from '../../src/checkout/discounts.service.js';
import { parseConfig } from '../../src/config/config.js';
import { DRIZZLE } from '../../src/database/database.module.js';
import type { Database } from '../../src/database/drizzle.js';
import { fillPeopleAndOrders, fillSettings } from '../../src/dev/test-shop/fill-people.js';
import { fillShop, SeedRefusedError } from '../../src/dev/test-shop/fill-shop.js';
import { makeOrders } from '../../src/dev/test-shop/make-orders.js';
import { makeShop } from '../../src/dev/test-shop/make-shop.js';
import {
  CONTACT_LINKS,
  CUSTOMERS,
  INFO_LINE,
  STAFF_MEMBER,
  USED_UP_CODE,
} from '../../src/dev/test-shop/shop-texts.js';
import { orders } from '../../src/orders/orders.schema.js';
import { ContactDetailsService } from '../../src/settings/contact-details.service.js';
import { ContactLinksService } from '../../src/settings/contact-links.service.js';
import { InfoLineService } from '../../src/settings/info-line.service.js';
import { inventoryReservations } from '../../src/inventory/inventory.schema.js';
import { outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import { shipments } from '../../src/shipping/shipping.schema.js';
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
  let password: string;
  const now = new Date();
  const shop = makeShop({ count: 60, today: shopDay() });
  const planned = makeOrders(shop, now);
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
    const variantIds = await fill();
    await fillSettings({
      infoLine: app.get(InfoLineService, { strict: false }),
      contactLinks: app.get(ContactLinksService, { strict: false }),
      contactDetails: app.get(ContactDetailsService, { strict: false }),
    });
    ({ password } = await fillPeopleAndOrders(
      planned,
      {
        db: app.get<Database>(DRIZZLE, { strict: false }),
        codes: app.get(AdminDiscountCodesService, { strict: false }),
        catalog: app.get(CatalogService, { strict: false }),
        inventory: app.get(InventoryService, { strict: false }),
        shipping: app.get(ShippingService, { strict: false }),
        discounts: app.get(DiscountsService, { strict: false }),
      },
      { variantIds, now },
    ));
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

  it('shows customers the settings', async () => {
    const get = async (url: string) => (await app.inject({ url })).json<unknown>();
    const { line } = storeInfoLineSchema.parse(await get('/store/info-line'));
    expect(line).toEqual({ text: INFO_LINE.text, link: INFO_LINE.link });
    const { links } = storeContactLinksSchema.parse(await get('/store/contact-links'));
    expect(links.map(({ network }) => network)).toEqual(
      CONTACT_LINKS.links.filter(({ hidden }) => !hidden).map(({ network }) => network),
    );
    const { details } = storeContactDetailsSchema.parse(await get('/store/contact-details'));
    expect(details?.email).toBe('hello@shop.example');
  });

  it('places every planned order, on its day, with a parcel once it was sent', async () => {
    const rows = await database.db
      .select({ order: orders, parcel: shipments.status })
      .from(orders)
      .leftJoin(shipments, eq(shipments.orderId, orders.id))
      .orderBy(orders.number);
    expect(rows.map(({ order }) => order.createdAt)).toEqual(planned.map((plan) => plan.placedAt));
    expect(rows.map(({ order }) => order.statusChangedAt)).toEqual(
      planned.map(({ placedAt, steps }) => steps.at(-1)?.at ?? placedAt),
    );
    const sent = new Set(['shipped', 'delivered', 'completed', 'returned']);
    for (const { order, parcel } of rows) expect(parcel !== null).toBe(sent.has(order.status));
  });

  it('keeps goods for open orders only, and sends nobody an email', async () => {
    const reservations = await database.db
      .select({ order: orders.status, goods: inventoryReservations.status })
      .from(inventoryReservations)
      .innerJoin(orders, eq(orders.id, inventoryReservations.orderId));
    expect(reservations.length).toBeGreaterThanOrEqual(planned.length);
    for (const { order, goods } of reservations) {
      const open = order === 'confirmed' || order === 'fulfilling';
      expect(goods).toBe(open ? 'active' : order === 'cancelled' ? 'released' : 'consumed');
    }
    const events = await database.db
      .select({ type: outboxEvents.eventType })
      .from(outboxEvents)
      .where(like(outboxEvents.eventType, 'order.%'));
    expect(events).toEqual([]);
  });

  it('counts each use of a discount code', async () => {
    const [code] = await database.db
      .select()
      .from(discountCodes)
      .where(eq(discountCodes.code, USED_UP_CODE));
    expect(code?.redemptionCount).toBe(code?.maxRedemptions);
    const [discounted] = await database.db
      .select({ total: count() })
      .from(orders)
      .where(sql`${orders.discountAmount} > 0`);
    expect(discounted?.total).toBeGreaterThan(3);
  });

  it('lets a customer sign in and see their orders; staff still need a second factor', async () => {
    const signIn = async (email: string) => {
      const response = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email, password },
      });
      return { authorization: `Bearer ${sessionSchema.parse(response.json()).token}` };
    };
    const [customer] = CUSTOMERS;
    const response = await app.inject({
      url: '/me/orders?limit=50',
      headers: await signIn(customer?.email ?? ''),
    });
    expect(orderListSchema.parse(response.json()).items).toHaveLength(
      planned.filter((order) => order.customer === customer).length,
    );
    const staff = await signIn(STAFF_MEMBER.email);
    expect((await app.inject({ url: '/admin/orders', headers: staff })).statusCode).toBe(403);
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
