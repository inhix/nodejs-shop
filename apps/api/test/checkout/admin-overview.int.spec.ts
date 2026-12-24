import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  adminOrderListSchema,
  adminOverviewSchema,
  salesReportSchema,
  sessionSchema,
} from '@shop/contracts';
import type {
  AdminOverview,
  FiscalReceiptStatus,
  Measure,
  OrderStatus,
  PaymentMethod,
  RefundMethod,
  RefundStatus,
  Role,
  ShipmentStatus,
} from '@shop/contracts';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { categories, products, productVariants } from '../../src/catalog/catalog.schema.js';
import { parseConfig } from '../../src/config/config.js';
import { fiscalReceipts } from '../../src/fiscalization/fiscalization.schema.js';
import { stockLevels } from '../../src/inventory/inventory.schema.js';
import { orders } from '../../src/orders/orders.schema.js';
import type { OrderEvent, OrderEventType } from '../../src/orders/order-state-machine.js';
import { OrdersService } from '../../src/orders/orders.service.js';
import { SalesReader } from '../../src/orders/sales.reader.js';
import { payments, refunds } from '../../src/payments/payments.schema.js';
import { shipments } from '../../src/shipping/shipping.schema.js';
import { hashPassword } from '../../src/users/password.js';
import { users } from '../../src/users/users.schema.js';
import { UNUSED_STORAGE } from '../support/config.js';
import { addPickupPoint } from '../support/pickup-points.js';
import { createTestDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { pastSecondFactor } from '../support/second-factor.js';

const PASSWORD = 'correct horse battery staple';
const PRICE = 90_000;

interface OrderLine {
  readonly variantId: string;
  readonly unitPriceAmount?: number;
  readonly quantity?: number;
  readonly measure?: Measure;
  readonly kind?: 'product' | 'sample';
}

const DAY_MS = 24 * 60 * 60 * 1000;

const STAFF_EVENTS: readonly OrderEventType[] = ['fulfilment_started', 'cancel_requested'];
/** What happens to an order until it is in each status. */
const PATHS: Record<OrderStatus, OrderEventType[]> = {
  pending_payment: [],
  paid: ['payment_succeeded'],
  confirmed: [],
  fulfilling: ['payment_succeeded', 'fulfilment_started'],
  shipped: ['payment_succeeded', 'fulfilment_started', 'parcel_accepted'],
  delivered: ['payment_succeeded', 'fulfilment_started', 'parcel_accepted', 'parcel_delivered'],
  completed: [
    'payment_succeeded',
    'fulfilment_started',
    'parcel_accepted',
    'parcel_delivered',
    'return_period_ended',
  ],
  cancelled: ['reservation_expired'],
  refund_pending: ['payment_succeeded', 'cancel_requested'],
  refunded: ['payment_succeeded', 'cancel_requested', 'refund_completed'],
  returned: ['fulfilment_started', 'parcel_accepted', 'parcel_returned'],
};

describe("the admin's overview and reports (real Postgres)", () => {
  let database: MigratedDatabase;
  let app: NestFastifyApplication;
  const sessions: Partial<Record<Role, string>> = {};
  let categoryId: string;
  let pickupPointId: string;
  /** On sale with plenty of stock: orders of it change nothing in the stock lists. */
  let plenty: string;

  beforeEach(async () => {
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
    for (const role of ['customer', 'staff', 'admin'] as const) sessions[role] = await signIn(role);
    const [category] = await database.db
      .insert(categories)
      .values({ slug: 'fabric', name: { uk: 'Тканини' } })
      .returning();
    categoryId = category?.id ?? '';
    pickupPointId = (await addPickupPoint(database.db)).id;
    plenty = (await variant({ onHand: 900 })).id;
  });

  afterEach(async () => {
    await app.close();
    await database.stop();
  });

  async function signIn(role: Role): Promise<string> {
    const email = `${role}@example.com`;
    await database.db.insert(users).values({
      email,
      passwordHash: await hashPassword(PASSWORD),
      firstName: 'Test',
      lastName: role,
      role,
    });
    const login = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email, password: PASSWORD },
    });
    return pastSecondFactor(database.db, sessionSchema.parse(login.json()).token);
  }

  async function variant(options: {
    onHand: number;
    reserved?: number;
    measure?: Measure;
    minQuantity?: number;
    status?: 'draft' | 'active';
    deleted?: boolean;
  }): Promise<{ id: string; sku: string }> {
    const { onHand, reserved = 0, measure = 'length', status = 'active' } = options;
    const [product] = await database.db
      .insert(products)
      .values({ categoryId, slug: `p-${randomUUID()}`, name: { uk: 'Льон' }, status })
      .returning();
    const sku = `SKU-${randomUUID()}`;
    const [row] = await database.db
      .insert(productVariants)
      .values({
        productId: product?.id ?? '',
        sku,
        priceAmount: 9_000,
        measure,
        minQuantity: options.minQuantity ?? 1,
        ...(options.deleted === true && { deletedAt: new Date() }),
      })
      .returning();
    const id = row?.id ?? '';
    await database.db.insert(stockLevels).values({ variantId: id, onHand, reserved });
    return { id, sku };
  }

  /** An order in a status, moved there by the state machine. `confirmed` and `returned` are COD. */
  async function order(
    status: OrderStatus,
    options: { placedAt?: Date; discount?: number; lines?: OrderLine[] } = {},
  ): Promise<string> {
    const { placedAt = new Date(), discount = 0, lines = [{ variantId: plenty }] } = options;
    const total = lines.reduce(
      (sum, line) => sum + (line.unitPriceAmount ?? PRICE) * (line.quantity ?? 1),
      0,
    );
    const method: PaymentMethod = status === 'confirmed' || status === 'returned' ? 'cod' : 'card';
    const placed = await database.db.transaction((tx) =>
      app.get(OrdersService).placeOrder(
        {
          userId: null,
          paymentMethod: method,
          customer: {
            email: 'olena@example.com',
            phone: '+380501234567',
            lastName: 'Коваль',
            firstName: 'Олена',
            paternalName: 'Петрівна',
          },
          locale: 'uk',
          lines: lines.map(({ variantId, unitPriceAmount = PRICE, quantity = 1, ...line }) => ({
            variantId,
            productName: { uk: 'Льон' },
            sku: 'LEN',
            attributes: {},
            unitPriceAmount,
            quantity,
            ...line,
          })),
          discountAmount: discount,
          shippingAmount: 0,
          paymentDueAt: method === 'card' ? new Date(Date.now() + DAY_MS) : null,
        },
        tx,
      ),
    );
    for (const type of PATHS[status]) {
      const event: OrderEvent =
        type === 'payment_succeeded'
          ? { type, actor: 'system', amount: total - discount, currency: 'UAH' }
          : { type, actor: STAFF_EVENTS.includes(type) ? 'staff' : 'system' };
      const result = await database.db.transaction((tx) =>
        app.get(OrdersService).applyEvent(placed.id, event, null, tx),
      );
      if (!result.ok) throw new Error(`could not apply ${type}`);
    }
    await database.db.update(orders).set({ createdAt: placedAt }).where(eq(orders.id, placed.id));
    return placed.id;
  }

  async function payment(orderId: string, excess = false): Promise<string> {
    const [row] = await database.db
      .insert(payments)
      .values({
        orderId,
        method: 'card',
        provider: 'monobank',
        providerRef: `inv-${randomUUID()}`,
        status: 'succeeded',
        ...(excess && { excessReason: 'duplicate' as const }),
        amount: PRICE,
        currency: 'UAH',
        idempotencyKey: randomUUID(),
        expiresAt: new Date(Date.now() + DAY_MS),
      })
      .returning();
    return row?.id ?? '';
  }

  async function refund(
    orderId: string,
    paymentId: string,
    status: RefundStatus,
    method: RefundMethod = 'provider',
  ) {
    await database.db
      .insert(refunds)
      .values({ orderId, paymentId, status, method, reason: 'order', amount: PRICE });
  }

  async function receipt(orderId: string, status: FiscalReceiptStatus, failedAt = new Date()) {
    await database.db.insert(fiscalReceipts).values({
      orderId,
      kind: 'sale',
      paymentId: await payment(orderId, true),
      amount: PRICE,
      status,
      updatedAt: failedAt,
    });
  }

  async function waybill(orderId: string, status: ShipmentStatus) {
    await database.db.insert(shipments).values({
      orderId,
      pickupPointId,
      carrier: 'nova_poshta',
      status,
      weightGrams: 500,
      lengthCm: 30,
      widthCm: 20,
      heightCm: 10,
      declaredValueAmount: PRICE,
    });
  }

  const get = (role: Role | undefined, url: string) => {
    const session = role === undefined ? undefined : sessions[role];
    return app.inject({
      method: 'GET',
      url,
      headers: session === undefined ? {} : { authorization: `Bearer ${session}` },
    });
  };

  const overview = async (role: Role = 'staff'): Promise<AdminOverview> =>
    adminOverviewSchema.parse((await get(role, '/admin/overview')).json());

  const listed = async (query: string) =>
    adminOrderListSchema
      .parse((await get('staff', `/admin/orders?${query}`)).json())
      .items.map((item) => item.id);

  it('is for staff only', async () => {
    expect((await get(undefined, '/admin/overview')).statusCode).toBe(401);
    expect((await get('customer', '/admin/overview')).statusCode).toBe(403);
  });

  it('is all zeros when there is nothing to do', async () => {
    expect(await overview('admin')).toEqual({
      orders: { paid: 0, confirmed: 0 },
      waybills: { none: 0, ready: 0, attention: 0 },
      problems: { transfer_due: 0, refund_refused: 0, excess_payment: 0, receipt_failed: 0 },
      stock: { low: { count: 0, items: [] }, soldOut: { count: 0, items: [] } },
      today: { orders: 0, amount: { amount: 0, currency: 'UAH' } },
    });
  });

  it('counts orders to pack and waybills', async () => {
    await order('pending_payment');
    await order('paid');
    await order('paid');
    await order('confirmed');
    await order('fulfilling');
    await waybill(await order('fulfilling'), 'queued');
    await waybill(await order('fulfilling'), 'failed');
    expect(await overview()).toMatchObject({
      orders: { paid: 2, confirmed: 1 },
      waybills: { none: 1, ready: 1, attention: 1 },
    });
  });

  it('counts money trouble, and each count matches the list it opens', async () => {
    const due = await order('refund_pending');
    await refund(due, await payment(due), 'pending', 'bank_transfer');
    const refused = await order('refund_pending');
    await refund(refused, await payment(refused), 'failed');
    // Sent again after a refusal, or already given back: nothing to do.
    const again = await order('refund_pending');
    const retried = await payment(again);
    await refund(again, retried, 'failed');
    await refund(again, retried, 'processing');
    const done = await order('refunded');
    await refund(done, await payment(done, true), 'succeeded');
    // Excess money: untouched, on its way back, and refused (listed as refused only).
    const excess = await order('paid');
    await payment(excess, true);
    const returning = await order('paid');
    await refund(returning, await payment(returning, true), 'processing');
    const excessRefused = await order('paid');
    await refund(excessRefused, await payment(excessRefused, true), 'failed');

    const { problems } = await overview();

    expect(problems).toEqual({
      transfer_due: 1,
      refund_refused: 2,
      excess_payment: 2,
      receipt_failed: 0,
    });
    expect(await listed('problem=transfer_due')).toEqual([due]);
    expect(await listed('problem=refund_refused')).toEqual([excessRefused, refused]);
    expect(await listed('problem=excess_payment')).toEqual([returning, excess]);
    // Together with the other filters.
    expect(await listed('problem=refund_refused&status=paid')).toEqual([excessRefused]);
    expect(await listed('problem=refund_refused&waybill=none')).toEqual([]);
    expect((await get('staff', '/admin/orders?problem=late')).statusCode).toBe(400);
  });

  it('counts receipts that failed in the last 30 days', async () => {
    const failed = await order('paid');
    await receipt(failed, 'failed');
    await receipt(failed, 'failed');
    await receipt(await order('paid'), 'failed', new Date(Date.now() - 31 * DAY_MS));
    await receipt(await order('paid'), 'pending');
    expect((await overview()).problems.receipt_failed).toBe(1);
    expect(await listed('problem=receipt_failed')).toEqual([failed]);
  });

  it('lists what is on sale and runs out, after reservations', async () => {
    await variant({ onHand: 30 });
    const low = await variant({ onHand: 40, reserved: 11 });
    const lower = await variant({ onHand: 5 });
    const belowCut = await variant({ onHand: 5, minQuantity: 10 });
    const reserved = await variant({ onHand: 20, reserved: 20 });
    const piece = await variant({ onHand: 0, measure: 'piece' });
    // Not on sale, or pieces that are still there.
    await variant({ onHand: 1, measure: 'piece' });
    await variant({ onHand: 0, status: 'draft' });
    await variant({ onHand: 0, deleted: true });

    const { stock } = await overview();

    expect(stock.low.count).toBe(2);
    expect(stock.low.items.map((item) => [item.sku, item.available])).toEqual([
      [lower.sku, 5],
      [low.sku, 29],
    ]);
    expect(stock.low.items[0]).toMatchObject({ productName: 'Льон', measure: 'length' });
    expect(stock.soldOut.count).toBe(3);
    expect(stock.soldOut.items.map((item) => item.sku)).toEqual([
      piece.sku,
      reserved.sku,
      belowCut.sku,
    ]);
  });

  it('names at most 20 variants and counts them all', async () => {
    for (let count = 0; count < 21; count += 1) await variant({ onHand: 0 });
    const { soldOut } = (await overview()).stock;
    expect(soldOut.count).toBe(21);
    expect(soldOut.items).toHaveLength(20);
  });

  it("shows today's sales to administrators only", async () => {
    await order('paid', { discount: 10_000 });
    await order('confirmed');
    await order('completed');
    for (const status of [
      'pending_payment',
      'cancelled',
      'refund_pending',
      'refunded',
      'returned',
    ] as const) {
      await order(status);
    }
    expect((await overview('admin')).today).toEqual({
      orders: 3,
      amount: { amount: 3 * PRICE - 10_000, currency: 'UAH' },
    });
    expect((await overview('staff')).today).toBeNull();
  });

  it('puts an order in the Kyiv day it was placed, quiet days as zeros', async () => {
    const { rows } = await database.db.execute<{ midnight: string }>(
      sql`SELECT to_char(date_trunc('day', now() AT TIME ZONE 'Europe/Kyiv') AT TIME ZONE 'Europe/Kyiv' AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS midnight`,
    );
    const midnight = new Date(rows[0]?.midnight ?? 0).getTime();
    await order('paid', { placedAt: new Date(midnight) });
    await order('paid', { placedAt: new Date(midnight - 1000) });

    const days = await app.get(SalesReader).byDay(3);

    expect(days.map((day) => day.orders)).toEqual([0, 1, 1]);
    expect(days.map((day) => day.amount)).toEqual([0, PRICE, PRICE]);
    expect(days.at(-1)?.day).toBe(
      new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv' }).format(new Date()),
    );
  });

  describe('GET /admin/reports/sales', () => {
    const report = async (query = '') =>
      salesReportSchema.parse((await get('admin', `/admin/reports/sales${query}`)).json());

    it('is for administrators only', async () => {
      expect((await get(undefined, '/admin/reports/sales')).statusCode).toBe(401);
      expect((await get('customer', '/admin/reports/sales')).statusCode).toBe(403);
      expect((await get('staff', '/admin/reports/sales')).statusCode).toBe(403);
      expect((await get('admin', '/admin/reports/sales?days=365')).statusCode).toBe(400);
    });

    it('covers 30 days unless asked for 7 or 90, and adds them up', async () => {
      await order('paid', { discount: 10_000 });
      await order('completed', { placedAt: new Date(Date.now() - 8 * DAY_MS) });
      await order('refunded');
      const month = await report();
      expect(month.days).toHaveLength(30);
      expect(month.total).toEqual({
        orders: 2,
        amount: { amount: 2 * PRICE - 10_000, currency: 'UAH' },
      });
      const week = await report('?days=7');
      expect(week.days).toHaveLength(7);
      expect(week.total.orders).toBe(1);
      expect(week.days.at(-1)).toMatchObject({ orders: 1, amount: { amount: PRICE - 10_000 } });
      expect((await report('?days=90')).days).toHaveLength(90);
    });

    it('puts the best-selling products first, all their variants together', async () => {
      const linen = await variant({ onHand: 0 });
      const [row] = await database.db
        .select({ productId: productVariants.productId })
        .from(productVariants)
        .where(eq(productVariants.id, linen.id));
      const productId = row?.productId ?? '';
      const [other] = await database.db
        .insert(productVariants)
        .values({ productId, sku: 'LEN-2', priceAmount: 9_000, measure: 'length' })
        .returning();
      const gone = await variant({ onHand: 0 });
      const old = await variant({ onHand: 0 });
      await order('paid', {
        lines: [
          { variantId: linen.id, unitPriceAmount: 9_000, quantity: 15, measure: 'length' },
          { variantId: gone.id, unitPriceAmount: 200_000 },
          // A sample is not a sale of the fabric.
          { variantId: linen.id, unitPriceAmount: 900_000, kind: 'sample' },
        ],
      });
      await order('confirmed', {
        lines: [
          { variantId: other?.id ?? '', unitPriceAmount: 10_000, quantity: 10, measure: 'length' },
        ],
      });
      await order('refunded', { lines: [{ variantId: old.id }] });
      await order('paid', {
        lines: [{ variantId: old.id }],
        placedAt: new Date(Date.now() - 31 * DAY_MS),
      });
      await database.db
        .update(products)
        .set({ deletedAt: new Date() })
        .where(
          eq(products.id, sql`(SELECT product_id FROM product_variants WHERE id = ${gone.id})`),
        );

      expect((await report()).products).toEqual([
        {
          productId,
          name: 'Льон',
          measure: 'length',
          quantity: 25,
          amount: { amount: 235_000, currency: 'UAH' },
        },
        {
          productId: null,
          name: 'Льон',
          measure: 'piece',
          quantity: 1,
          amount: { amount: 200_000, currency: 'UAH' },
        },
      ]);
    });

    it('names at most 20 products', async () => {
      const lines: OrderLine[] = [];
      for (let count = 0; count < 21; count += 1) {
        lines.push({ variantId: (await variant({ onHand: 0 })).id });
      }
      await order('paid', { lines });
      expect((await report()).products).toHaveLength(20);
    });
  });
});
