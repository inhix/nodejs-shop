import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { MAX_POPULAR_FABRICS, storePopularFabricsSchema } from '@shop/contracts';
import type { OrderStatus, PaymentMethod } from '@shop/contracts';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import {
  categories,
  productPopularity,
  products,
  productVariants,
} from '../../src/catalog/catalog.schema.js';
import { PopularFabricsJob } from '../../src/catalog/popular-fabrics.job.js';
import { parseConfig } from '../../src/config/config.js';
import { stockLevels } from '../../src/inventory/inventory.schema.js';
import { orderItems, orders } from '../../src/orders/orders.schema.js';
import { OrdersService } from '../../src/orders/orders.service.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { reachablePositions } from '../support/order-states.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

/** The database refuses an order that skips a step, so each walks its shortest real way. */
const POSITIONS = [...reachablePositions().values()].map(({ start, steps }) => ({
  start,
  steps,
  status: steps.at(-1)?.status ?? start.status,
  paymentMethod: steps.at(-1)?.paymentMethod ?? start.paymentMethod,
}));

interface Purchase {
  readonly variantId: string;
  readonly customer: number;
  readonly status?: OrderStatus;
  readonly paymentMethod?: PaymentMethod;
  readonly daysAgo?: number;
  readonly quantity?: number;
  readonly measure?: 'piece' | 'length';
  readonly kind?: 'product' | 'sample';
}

describe('popular fabrics (#408, real Postgres)', () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  let job: PopularFabricsJob;
  let categoryId: string;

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
    job = new PopularFabricsJob(database.db, app.get(OrdersService));
    const [category] = await database.db
      .insert(categories)
      .values({ name: { uk: 'Тканини' }, slug: 'tkanyny' })
      .returning({ id: categories.id });
    categoryId = category?.id ?? '';
  });

  afterAll(async () => {
    await app.close();
    await database.stop();
  });

  beforeEach(async () => {
    await database.db.delete(orderItems);
    await database.db.delete(orders);
    await database.db.delete(productPopularity);
    await database.db.delete(stockLevels);
    await database.db.delete(productVariants);
    await database.db.delete(products);
  });

  async function variantOf(productId: string, fabric = true, stock = 100): Promise<string> {
    const [variant] = await database.db
      .insert(productVariants)
      .values({
        productId,
        sku: `SKU-${randomUUID()}`,
        priceAmount: 1_000,
        ...(fabric && { measure: 'length' as const, minQuantity: 5, quantityStep: 1 }),
      })
      .returning({ id: productVariants.id });
    const id = variant?.id ?? '';
    await database.db.insert(stockLevels).values({ variantId: id, onHand: stock });
    return id;
  }

  async function product(
    uk: string,
    options: { fabric?: boolean; stock?: number; status?: 'draft' | 'active' } = {},
  ): Promise<{ id: string; variantId: string }> {
    const [row] = await database.db
      .insert(products)
      .values({
        categoryId,
        name: { uk, en: `${uk} (en)` },
        slug: `p-${randomUUID()}`,
        status: options.status ?? 'active',
      })
      .returning({ id: products.id });
    const id = row?.id ?? '';
    return { id, variantId: await variantOf(id, options.fabric, options.stock) };
  }

  async function buy(purchase: Purchase): Promise<string> {
    const { variantId, customer, status = 'completed', daysAgo = 0, quantity = 10 } = purchase;
    const way = POSITIONS.find(
      (position) =>
        position.status === status &&
        (purchase.paymentMethod ?? position.paymentMethod) === position.paymentMethod,
    );
    if (way === undefined) throw new Error(`No order can be ${status}`);
    const [order] = await database.db
      .insert(orders)
      .values({
        ...way.start,
        paymentDueAt: way.start.status === 'pending_payment' ? new Date() : null,
        customerEmail: 'olena@example.com',
        customerPhone: `+38050${String(customer).padStart(7, '0')}`,
        customerLastName: 'Коваль',
        customerFirstName: 'Олена',
        subtotalAmount: 1_000 * quantity,
        totalAmount: 1_000 * quantity,
        accessTokenHash: randomUUID(),
        createdAt: sql`now() - make_interval(days => ${daysAgo}::int)`,
      })
      .returning({ id: orders.id });
    const orderId = order?.id ?? '';
    for (const step of way.steps) {
      await database.db
        .update(orders)
        .set({ status: step.status, paymentMethod: step.paymentMethod })
        .where(eq(orders.id, orderId));
    }
    await database.db.insert(orderItems).values({
      orderId,
      variantId,
      productName: { uk: 'Тканина' },
      sku: 'SKU',
      variantAttributes: {},
      unitPriceAmount: 1_000,
      quantity,
      lineTotalAmount: 1_000 * quantity,
      measure: purchase.measure ?? 'length',
      kind: purchase.kind ?? 'product',
    });
    return orderId;
  }

  /** One order from each of `count` different customers. */
  async function buyers(count: number, purchase: Omit<Purchase, 'customer'>): Promise<void> {
    for (let customer = 1; customer <= count; customer += 1) await buy({ ...purchase, customer });
  }

  async function counts(): Promise<Record<string, number>> {
    const rows = await database.db.select().from(productPopularity);
    return Object.fromEntries(rows.map((row) => [row.productId, row.buyers]));
  }

  async function popular(locale = 'uk'): Promise<string[]> {
    const response = await app.inject({
      method: 'GET',
      url: `/store/popular-fabrics?locale=${locale}`,
    });
    expect(response.statusCode).toBe(200);
    return storePopularFabricsSchema.parse(response.json()).items.map((item) => item.name);
  }

  it('ranks by different customers, not by metres or orders', async () => {
    const many = await product('Льон');
    const metres = await product('Сатин');
    await buyers(4, { variantId: many.variantId });
    await buyers(3, { variantId: metres.variantId, quantity: 500 });
    await buy({ variantId: metres.variantId, customer: 1 });
    await buy({ variantId: metres.variantId, customer: 1 });
    await job.handle();
    expect(await counts()).toEqual({ [many.id]: 4, [metres.id]: 3 });
    expect(await popular()).toEqual(['Льон', 'Сатин']);
    expect(await popular('en')).toEqual(['Льон (en)', 'Сатин (en)']);
  });

  it('counts a customer once for two colours of one fabric', async () => {
    const fabric = await product('Льон');
    const blue = await variantOf(fabric.id);
    await buy({ variantId: fabric.variantId, customer: 1 });
    await buy({ variantId: blue, customer: 1 });
    await buy({ variantId: blue, customer: 2 });
    await job.handle();
    expect(await counts()).toEqual({ [fabric.id]: 2 });
  });

  it('counts card orders once paid, and cash on delivery once sent (#425 N13)', async () => {
    const byPosition = new Map<string, string>();
    for (const { paymentMethod, status } of POSITIONS) {
      const fabric = await product(status);
      byPosition.set(fabric.id, `${paymentMethod}:${status}`);
      await buy({ variantId: fabric.variantId, customer: 1, status, paymentMethod });
    }
    await job.handle();
    const counted = Object.keys(await counts()).map((id) => byPosition.get(id));
    expect(counted.sort()).toEqual([
      'card:completed',
      'card:delivered',
      'card:fulfilling',
      'card:paid',
      'card:shipped',
      'cod:completed',
      'cod:delivered',
      'cod:shipped',
    ]);
  });

  it('ignores samples, pieces and orders older than 90 days', async () => {
    const fabric = await product('Льон');
    const shirt = await product('Сорочка', { fabric: false });
    const { variantId } = fabric;
    await buy({ variantId, customer: 1, kind: 'sample', measure: 'piece', quantity: 1 });
    await buy({ variantId, customer: 2, daysAgo: 91 });
    await buy({ variantId, customer: 3, daysAgo: 89 });
    await buyers(3, { variantId: shirt.variantId, measure: 'piece' });
    await job.handle();
    expect(await counts()).toEqual({ [fabric.id]: 1 });
  });

  it('takes a fabric off again when its orders are undone, and keeps the others right', async () => {
    const cancelled = await product('Льон');
    const kept = await product('Сатин');
    const orderIds: string[] = [];
    for (const customer of [1, 2, 3]) {
      orderIds.push(await buy({ variantId: cancelled.variantId, customer, status: 'paid' }));
    }
    await buyers(3, { variantId: kept.variantId });
    await job.handle();
    expect(await popular()).toHaveLength(2);

    for (const id of orderIds) {
      await database.db.update(orders).set({ status: 'refund_pending' }).where(eq(orders.id, id));
    }
    await buy({ variantId: kept.variantId, customer: 4 });
    await job.handle();
    expect(await counts()).toEqual({ [kept.id]: 4 });
    expect(await popular()).toEqual(['Сатин']);
    // Running again changes nothing.
    await job.handle();
    expect(await counts()).toEqual({ [kept.id]: 4 });
  });

  it('shows only visible fabrics in stock with at least 3 customers', async () => {
    const shown = await product('Льон');
    const two = await product('Двоє');
    const soldOut = await product('Немає', { stock: 4 });
    const draft = await product('Чернетка', { status: 'draft' });
    await buyers(3, { variantId: shown.variantId });
    await buyers(2, { variantId: two.variantId });
    await buyers(5, { variantId: soldOut.variantId });
    await buyers(5, { variantId: draft.variantId });
    await job.handle();
    expect(await popular()).toEqual(['Льон']);
  });

  it('returns at most 14, the newer first among equals, and is empty without sales', async () => {
    expect(await popular()).toEqual([]);
    const names: string[] = [];
    for (let index = 0; index < MAX_POPULAR_FABRICS + 1; index += 1) {
      const fabric = await product(`Льон ${String(index)}`);
      names.unshift(`Льон ${String(index)}`);
      await database.db.insert(productPopularity).values({ productId: fabric.id, buyers: 3 });
    }
    expect(await popular()).toEqual(names.slice(0, MAX_POPULAR_FABRICS));
  });

  it('refuses an unknown language', async () => {
    const response = await app.inject({ method: 'GET', url: '/store/popular-fabrics?locale=de' });
    expect(response.statusCode).toBe(400);
  });
});
