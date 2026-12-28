import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { adminCategorySchema, adminProductSchema, sessionSchema } from '@shop/contracts';
import type { AdminProduct } from '@shop/contracts';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { catalogChanged } from '../../src/catalog/catalog.events.js';
import type { CatalogChanged } from '../../src/catalog/catalog.events.js';
import { categories, productImages } from '../../src/catalog/catalog.schema.js';
import { RefreshShopJob, RefreshShopStockJob } from '../../src/catalog/refresh-shop.job.js';
import { REFRESHED_BY_ITSELF_MS, ShopRefresher } from '../../src/catalog/shop-refresher.js';
import { parseConfig } from '../../src/config/config.js';
import type { StockMoved } from '../../src/inventory/inventory.events.js';
import { envelopeOf, outboxEvents } from '../../src/platform/outbox/outbox.schema.js';
import type { EventEnvelope } from '../../src/platform/outbox/outbox-event.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { pastSecondFactor } from '../support/second-factor.js';

const PASSWORD = 'correct horse battery staple';
const SECRET = 'a-secret-made-up-for-this-test-only';

describe('telling the storefront what staff changed (#643, real Postgres)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let token: string;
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
    const email = 'changes@example.com';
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
    categoryId = await newCategory();
  });

  beforeEach(async () => {
    await database.db.delete(outboxEvents);
  });

  afterAll(async () => {
    await app.close();
    await database.stop();
  });

  function unique(prefix: string): string {
    counter += 1;
    return `${prefix}-${String(counter)}`;
  }

  async function call(
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    payload?: Record<string, unknown>,
  ) {
    const response = await app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${token}` },
      ...(payload !== undefined && { payload }),
    });
    expect(response.statusCode, response.body).toBeLessThan(300);
    return response;
  }

  async function newCategory(parentId: string | null = null): Promise<string> {
    const response = await call('POST', '/admin/categories', {
      name: { uk: unique('Тканини') },
      slug: unique('tkanyny'),
      parentId,
    });
    return adminCategorySchema.parse(response.json()).id;
  }

  const variant = (color: string) => ({
    sku: unique('CH'),
    price: { amount: 100, currency: 'UAH' },
    attributes: { color },
  });

  async function newProduct(): Promise<AdminProduct> {
    const response = await call('POST', '/admin/products', {
      categoryId,
      name: { uk: unique('Льон') },
      slug: unique('lon'),
      variants: [variant('білий'), variant('сірий')],
    });
    return adminProductSchema.parse(response.json());
  }

  async function events(): Promise<EventEnvelope<unknown>[]> {
    const rows = await database.db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.eventType, catalogChanged.type))
      .orderBy(asc(outboxEvents.createdAt), asc(outboxEvents.id));
    return rows.map(envelopeOf);
  }

  /** What was written since the last look, as `kind:id`. */
  async function changed(): Promise<string[]> {
    const found = (await events()).map(
      ({ aggregateId, payload }) => `${(payload as CatalogChanged).kind}:${aggregateId}`,
    );
    await database.db.delete(outboxEvents);
    return found;
  }

  it('records every change of a product, its variants and its stock', async () => {
    const product = await newProduct();
    const mine = [`product:${product.id}`];
    expect(await changed()).toEqual(mine);
    const [first, second] = product.variants;

    await call('PATCH', `/admin/products/${product.id}`, { version: 1, name: { uk: 'Новий' } });
    expect(await changed()).toEqual(mine);
    // Nothing changed, nothing to tell.
    await call('PATCH', `/admin/products/${product.id}`, { version: 2, name: { uk: 'Новий' } });
    expect(await changed()).toEqual([]);

    await call('POST', `/admin/products/${product.id}/variants`, variant('чорний'));
    expect(await changed()).toEqual(mine);
    await call('PATCH', `/admin/variants/${String(first?.id)}`, {
      version: 1,
      price: { amount: 200, currency: 'UAH' },
    });
    expect(await changed()).toEqual(mine);
    await call('PUT', `/admin/variants/${String(first?.id)}/stock`, {
      available: 5,
      version: 1,
      reason: 'received',
    });
    expect(await changed()).toEqual(mine);
    await call('DELETE', `/admin/variants/${String(second?.id)}?version=1`);
    expect(await changed()).toEqual(mine);
    await call('DELETE', `/admin/products/${product.id}?version=2`);
    expect(await changed()).toEqual(mine);
  });

  it('records every change of a product’s photos', async () => {
    const product = await newProduct();
    const mine = [`product:${product.id}`];
    const images = await database.db
      .insert(productImages)
      .values(
        [0, 1].map((sortOrder) => ({
          productId: product.id,
          s3Key: `products/${product.id}/${randomUUID()}.png`,
          sortOrder,
        })),
      )
      .returning({ id: productImages.id });
    const [first, second] = images.map(({ id }) => id);
    await changed();

    await call('PUT', `/admin/products/${product.id}/images/order`, { ids: [second, first] });
    expect(await changed()).toEqual(mine);
    await call('PATCH', `/admin/product-images/${String(first)}`, {
      version: 1,
      alt: { uk: 'Льон' },
    });
    expect(await changed()).toEqual(mine);
    await call('DELETE', `/admin/product-images/${String(first)}?version=2`);
    expect(await changed()).toEqual(mine);
  });

  it('records every change of a category', async () => {
    const parent = await newCategory();
    const [first, second] = [await newCategory(parent), await newCategory(parent)];
    expect(await changed()).toEqual([parent, first, second].map((id) => `category:${id}`));

    await call('PATCH', `/admin/categories/${first}`, { version: 1, name: { uk: 'Шовк' } });
    expect(await changed()).toEqual([`category:${first}`]);
    await call('PUT', '/admin/categories/order', { parentId: parent, ids: [second, first] });
    expect([...new Set(await changed())]).toContain(`category:${first}`);
    await database.db
      .update(categories)
      .set({ imageKey: `categories/${second}/${randomUUID()}.png` })
      .where(eq(categories.id, second));
    await call('DELETE', `/admin/categories/${second}/image?version=1`);
    expect(await changed()).toEqual([`category:${second}`]);
    await call('DELETE', `/admin/categories/${second}?version=2`);
    expect(await changed()).toEqual([`category:${second}`]);
  });

  describe('the message', () => {
    let storefront: Server;
    let url: string;
    let status: number;
    let received: { path: string | undefined; authorization: string | undefined; body: unknown }[];

    beforeAll(async () => {
      storefront = createServer((request, response) => {
        let text = '';
        request.on('data', (chunk: Buffer) => (text += chunk.toString()));
        request.on('end', () => {
          received.push({
            path: request.url,
            authorization: request.headers.authorization,
            body: JSON.parse(text),
          });
          response.writeHead(status, status === 302 ? { location: '/elsewhere' } : {}).end();
        });
      });
      await new Promise<void>((resolve) => storefront.listen(0, '127.0.0.1', resolve));
      url = `http://127.0.0.1:${String((storefront.address() as AddressInfo).port)}`;
    });

    beforeEach(() => {
      status = 204;
      received = [];
    });

    afterAll(async () => {
      await new Promise((resolve) => storefront.close(resolve));
    });

    const refresher = () => new ShopRefresher(database.db, { storefrontUrl: url, secret: SECRET });
    const job = () => new RefreshShopJob(refresher());

    async function lastEvent(): Promise<EventEnvelope<CatalogChanged>> {
      return job().schema.parse((await events()).at(-1));
    }

    it('names a product’s address and its former ones', async () => {
      const product = await newProduct();
      const [now, later] = [unique('lon'), unique('lon')];
      await call('PATCH', `/admin/products/${product.id}`, { version: 1, slug: now });
      await call('PATCH', `/admin/products/${product.id}`, { version: 2, slug: later });
      await job().handle(await lastEvent());

      expect(received).toHaveLength(1);
      expect(received[0]).toMatchObject({
        path: '/api/refresh',
        authorization: `Bearer ${SECRET}`,
      });
      const { products } = received[0]?.body as { products: string[] };
      expect(products.sort()).toEqual([product.slug, now, later].sort());
    });

    it('names a deleted product too: its page must go', async () => {
      const product = await newProduct();
      await call('DELETE', `/admin/products/${product.id}?version=1`);
      await job().handle(await lastEvent());
      expect(received[0]?.body).toEqual({ products: [product.slug] });
    });

    it('asks to forget everything after a category changed', async () => {
      await newCategory();
      await job().handle(await lastEvent());
      expect(received[0]?.body).toEqual({ everything: true });
    });

    it('asks to forget everything after a sale: the menu may have a link more or less (#752)', async () => {
      const [variant] = (await newProduct()).variants;
      const day = new Date().toISOString().slice(0, 10);
      const sale = { price: { amount: 50, currency: 'UAH' }, startsOn: day, endsOn: '2099-12-31' };
      await call('PATCH', `/admin/variants/${variant?.id ?? ''}`, { version: 1, sale });
      await job().handle(await lastEvent());
      expect(received[0]?.body).toEqual({ everything: true });
    });

    it.each([302, 401, 500])('fails, to be tried again, when the shop answers %i', async (code) => {
      await newProduct();
      status = code;
      await expect(job().handle(await lastEvent())).rejects.toThrow();
      expect(received).toHaveLength(1);
    });

    it('fails when the shop does not answer, until the change shows by itself', async () => {
      await newProduct();
      const down = new RefreshShopJob(
        new ShopRefresher(database.db, { storefrontUrl: 'http://127.0.0.1:1', secret: SECRET }),
      );
      const event = await lastEvent();
      await expect(down.handle(event)).rejects.toThrow();
      const occurredAt = new Date(Date.now() - REFRESHED_BY_ITSELF_MS - 1).toISOString();
      await expect(down.handle({ ...event, occurredAt })).resolves.toBeUndefined();
    });

    it('does nothing when no secret is set', async () => {
      await newProduct();
      await new RefreshShopJob(new ShopRefresher(database.db, undefined)).handle(await lastEvent());
      expect(received).toEqual([]);
    });

    describe('after an order', () => {
      const moved = (variants: StockMoved['variants'], occurredAt = new Date().toISOString()) =>
        new RefreshShopStockJob(database.db, refresher()).handle({
          eventId: randomUUID(),
          type: 'stock.moved',
          aggregateType: 'order',
          aggregateId: randomUUID(),
          occurredAt,
          payload: { variants },
        });

      it.each([
        ['sold out', 1, 0, true],
        ['came back', 0, 1, true],
        ['has some left', 5, 1, false],
        ['stays sold out', 0, 0, false],
      ])('refreshes a product when it turned: %s', async (_what, before, after, refreshed) => {
        const product = await newProduct();
        await moved([{ variantId: product.variants[0]?.id ?? '', before, after }]);
        expect(received.map(({ body }) => body)).toEqual(
          refreshed ? [{ products: [product.slug] }] : [],
        );
      });

      it('counts a fabric as sold out below its minimum cut', async () => {
        const response = await call('POST', '/admin/products', {
          categoryId,
          name: { uk: unique('Льон') },
          slug: unique('lon'),
          variants: [
            {
              sku: unique('CH'),
              measure: 'length',
              pricePerMetre: { amount: 50_000, currency: 'UAH' },
              minQuantity: 5,
              quantityStep: 1,
              attributes: {},
            },
          ],
        });
        const fabric = adminProductSchema.parse(response.json());
        const variantId = fabric.variants[0]?.id ?? '';
        await moved([{ variantId, before: 20, after: 5 }]);
        expect(received).toEqual([]);
        await moved([{ variantId, before: 5, after: 4 }]);
        expect(received.map(({ body }) => body)).toEqual([{ products: [fabric.slug] }]);
      });

      it('names each product of the order that turned once, and no other', async () => {
        const [turned, other] = [await newProduct(), await newProduct()];
        await moved([
          ...turned.variants.map(({ id }) => ({ variantId: id, before: 1, after: 0 })),
          ...other.variants.map(({ id }) => ({ variantId: id, before: 9, after: 8 })),
        ]);
        expect(received.map(({ body }) => body)).toEqual([{ products: [turned.slug] }]);
      });

      it('leaves out a variant deleted since, and an event too old to matter', async () => {
        const product = await newProduct();
        const variantId = product.variants[0]?.id ?? '';
        const old = new Date(Date.now() - REFRESHED_BY_ITSELF_MS - 1).toISOString();
        await moved([{ variantId, before: 1, after: 0 }], old);
        await call('DELETE', `/admin/variants/${variantId}?version=1`);
        await moved([{ variantId, before: 1, after: 0 }]);
        expect(received).toEqual([]);
      });
    });
  });
});
