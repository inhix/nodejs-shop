import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  adminOrderListSchema,
  adminOverviewSchema,
  adminProductSchema,
  attentionListSchema,
  salesReportSchema,
  sessionSchema,
  WAYBILL_DELAYED_MINUTES,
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
import {
  backInStockRequests,
  categories,
  products,
  productVariants,
} from '../../src/catalog/catalog.schema.js';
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
    at = new Date(),
  ): Promise<string> {
    const [row] = await database.db
      .insert(refunds)
      .values({
        orderId,
        paymentId,
        status,
        method,
        reason: 'order',
        amount: PRICE,
        createdAt: at,
        updatedAt: at,
      })
      .returning();
    return row?.id ?? '';
  }

  async function receipt(
    orderId: string,
    status: FiscalReceiptStatus,
    failedAt = new Date(),
  ): Promise<string> {
    const [row] = await database.db
      .insert(fiscalReceipts)
      .values({
        orderId,
        kind: 'sale',
        paymentId: await payment(orderId, true),
        amount: PRICE,
        status,
        updatedAt: failedAt,
      })
      .returning();
    return row?.id ?? '';
  }

  /** Asked for at `createdAt`, and in this status since `at`. */
  async function waybill(
    orderId: string,
    status: ShipmentStatus,
    at = new Date(),
    createdAt = at,
  ): Promise<string> {
    const withoutNumber: ShipmentStatus[] = ['queued', 'creating', 'needs_check', 'failed'];
    const [row] = await database.db
      .insert(shipments)
      .values({
        orderId,
        pickupPointId,
        carrier: 'nova_poshta',
        status,
        claimedUntil: status === 'creating' ? new Date(Date.now() + 60_000) : null,
        waybillNumber: withoutNumber.includes(status) ? null : randomUUID().slice(0, 20),
        weightGrams: 500,
        lengthCm: 30,
        widthCm: 20,
        heightCm: 10,
        declaredValueAmount: PRICE,
        createdAt,
        updatedAt: at,
      })
      .returning();
    return row?.id ?? '';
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
      problems: {
        refunded_outside: 0,
        transfer_due: 0,
        refund_refused: 0,
        refund_unconfirmed: 0,
        excess_payment: 0,
        receipt_failed: 0,
      },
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
      refunded_outside: 0,
      transfer_due: 1,
      refund_refused: 2,
      refund_unconfirmed: 0,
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

  describe('GET /admin/attention (#477 V3)', () => {
    /** `n` minutes ago. */
    const ago = (n: number) => new Date(Date.now() - n * 60_000);
    const attention = async (query = '') =>
      attentionListSchema.parse((await get('staff', `/admin/attention${query}`)).json());
    const kinds = async () => (await attention()).items.map((item) => [item.kind, item.order.id]);

    it('is for staff only, and refuses a page marker it did not give', async () => {
      expect((await get(undefined, '/admin/attention')).statusCode).toBe(401);
      expect((await get('customer', '/admin/attention')).statusCode).toBe(403);
      expect((await get('staff', '/admin/attention?cursor=abc')).statusCode).toBe(400);
      expect((await get('staff', '/admin/attention?kind=lost')).statusCode).toBe(400);
      expect(await attention()).toEqual({ items: [], nextCursor: null });
    });

    it('puts everything that waits for a person in one list, the longest waiting first', async () => {
      const packed = async (status: ShipmentStatus, at: Date, createdAt?: Date) => {
        const id = await order('fulfilling');
        await waybill(id, status, at, createdAt);
        return id;
      };
      const receiptOrder = await order('completed');
      await receipt(receiptOrder, 'failed', ago(300));
      const refused = await packed('failed', ago(20), ago(1000));
      const due = await order('refund_pending');
      const transfer = await refund(due, await payment(due), 'pending', 'bank_transfer', ago(600));
      const unsure = await packed('needs_check', ago(500));
      const delayed = await packed('queued', ago(1), ago(WAYBILL_DELAYED_MINUTES + 10));
      const stuck = await packed('creating', ago(1), ago(WAYBILL_DELAYED_MINUTES + 5));
      const lost = await order('shipped');
      await waybill(lost, 'lost', ago(400), ago(9000));
      const failed = await order('refund_pending');
      const paid = await payment(failed);
      await refund(failed, paid, 'failed', 'provider', ago(700));
      // Refused again a day later: still one thing to do, waiting since the first time.
      await refund(failed, paid, 'failed', 'provider', ago(2));

      const { items } = await attention();

      expect(items.map((item) => [item.kind, item.order.id])).toEqual([
        ['refund_refused', failed],
        ['transfer_due', due],
        ['waybill_needs_check', unsure],
        ['waybill_lost', lost],
        ['receipt_failed', receiptOrder],
        ['waybill_delayed', delayed],
        ['waybill_delayed', stuck],
        ['waybill_failed', refused],
      ]);
      expect(items[1]).toMatchObject({
        id: transfer,
        amount: { amount: PRICE, currency: 'UAH' },
        order: { status: 'refund_pending', customer: { lastName: 'Коваль', firstName: 'Олена' } },
      });
      expect(items[2]?.amount).toBeNull();
      // Its page has the rest of the customer's details.
      const { body } = await get('staff', '/admin/attention');
      expect(body).not.toMatch(/\+380501234567|olena@example.com/);
      const [first] = await database.db.select().from(orders).where(eq(orders.id, failed));
      expect(items[0]?.order.number).toBe(first?.number);
    });

    it('leaves out what the shop does itself, and what is settled', async () => {
      const again = await order('refund_pending');
      const retried = await payment(again);
      await refund(again, retried, 'failed');
      await refund(again, retried, 'processing');
      const asked = await order('refund_pending');
      await refund(asked, await payment(asked), 'pending', 'provider', ago(500));
      await payment(await order('paid'), true);
      await receipt(await order('paid'), 'failed', new Date(Date.now() - 31 * DAY_MS));
      await receipt(await order('paid'), 'pending', ago(500));
      await waybill(await order('fulfilling'), 'queued', ago(WAYBILL_DELAYED_MINUTES - 5));
      await waybill(await order('fulfilling'), 'created', ago(5000));
      await waybill(await order('shipped'), 'in_transit', ago(5000));
      await order('fulfilling');
      // Refused once, then made.
      const retriedWaybill = await order('fulfilling');
      await waybill(retriedWaybill, 'failed', ago(90));
      await waybill(retriedWaybill, 'created', ago(80));
      await waybill(await order('cancelled'), 'failed', ago(90));
      expect((await attention()).items).toEqual([]);
    });

    it('lists the waybill a cancelled order still has, until the parcel comes back', async () => {
      const cancelled = await order('cancelled');
      await waybill(cancelled, 'created', ago(50));
      const refunding = await order('refund_pending');
      await waybill(refunding, 'in_transit', ago(40));
      const refunded = await order('refunded');
      await waybill(refunded, 'arrived', ago(30));
      await waybill(await order('cancelled'), 'cancelled', ago(30));
      await waybill(await order('cancelled'), 'returning', ago(30));
      // Collected, then sent back by the customer.
      await waybill(await order('refund_pending'), 'delivered', ago(30));

      expect(await kinds()).toEqual([
        ['waybill_of_cancelled', cancelled],
        ['waybill_of_cancelled', refunding],
        ['waybill_of_cancelled', refunded],
      ]);
      expect((await overview()).waybills).toEqual({ none: 0, ready: 0, attention: 3 });
    });

    it('lists a parcel no longer tracked, and does not call it on its way (#571)', async () => {
      const untracked = await order('shipped');
      const parcel = await waybill(untracked, 'in_transit', ago(5), ago(90_000));
      const stoppedAt = ago(60);
      await database.db
        .update(shipments)
        .set({ trackingStoppedAt: stoppedAt })
        .where(eq(shipments.id, parcel));
      const moving = await order('shipped');
      await waybill(moving, 'in_transit', ago(5));

      expect((await attention()).items).toMatchObject([
        { kind: 'parcel_untracked', since: stoppedAt.toISOString(), order: { id: untracked } },
      ]);
      expect((await overview()).waybills.attention).toBe(1);
      expect(await listed('waybill=attention')).toEqual([untracked]);
      expect(await listed('waybill=moving')).toEqual([moving]);
    });

    it('lists an order not sent yet whose money was returned in the cabinet (#571)', async () => {
      const manual = async (status: OrderStatus, excess: boolean, refunded: RefundStatus) => {
        const id = await order(status);
        const refundId = await refund(id, await payment(id, excess), refunded);
        await database.db.update(refunds).set({ reason: 'manual' }).where(eq(refunds.id, refundId));
        return id;
      };
      const outside = await manual('fulfilling', false, 'succeeded');
      // Sent already, or the money was not the order's.
      await manual('shipped', false, 'succeeded');
      await manual('paid', true, 'succeeded');
      // The shop's own refund.
      const own = await order('paid');
      await refund(own, await payment(own), 'succeeded');

      expect(await kinds()).toEqual([['refunded_outside', outside]]);
      expect((await overview()).problems.refunded_outside).toBe(1);
      expect(await listed('problem=refunded_outside')).toEqual([outside]);
    });

    it('lists a refund LiqPay has not confirmed in 14 days (#571)', async () => {
      const processing = async (days: number, failureReason: string | null) => {
        const id = await order('refund_pending');
        const at = new Date(Date.now() - days * DAY_MS);
        const refundId = await refund(id, await payment(id), 'processing', 'provider', at);
        await database.db.update(refunds).set({ failureReason }).where(eq(refunds.id, refundId));
        return id;
      };
      const unconfirmed = await processing(15, 'from_future_income');
      await processing(13, 'from_future_income');
      await processing(15, null);

      const { items } = await attention();
      expect(items.map((item) => [item.kind, item.order.id])).toEqual([
        ['refund_unconfirmed', unconfirmed],
      ]);
      // It waits for a person since the 14 days ended, not since the refund.
      expect(Date.now() - Date.parse(items[0]?.since ?? '')).toBeLessThan(1.1 * DAY_MS);
      expect((await overview()).problems.refund_unconfirmed).toBe(1);
      expect(await listed('problem=refund_unconfirmed')).toEqual([unconfirmed]);
    });

    it('lists an order once for each problem, but counts it once', async () => {
      const both = await order('fulfilling');
      await waybill(both, 'failed', ago(10));
      await receipt(both, 'failed', ago(30));
      await receipt(both, 'failed', ago(20));
      expect(await kinds()).toEqual([
        ['receipt_failed', both],
        ['receipt_failed', both],
        ['waybill_failed', both],
      ]);
      expect((await overview()).problems.receipt_failed).toBe(1);
    });

    it('does not call a waybill ready that Nova Poshta has not made for a while (V24)', async () => {
      const delayed = await order('fulfilling');
      await waybill(delayed, 'queued', ago(1), ago(WAYBILL_DELAYED_MINUTES + 1));
      const fresh = await order('fulfilling');
      await waybill(fresh, 'queued');
      expect((await overview()).waybills).toEqual({ none: 0, ready: 1, attention: 1 });
      expect(await listed('waybill=ready')).toEqual([fresh]);
      expect(await listed('waybill=attention')).toEqual([delayed]);
    });

    it('pages through mixed problems of the same moment, also when one is solved meanwhile', async () => {
      const at = ago(100);
      for (let count = 0; count < 2; count += 1) {
        await waybill(await order('fulfilling'), 'failed', at);
        await receipt(await order('paid'), 'failed', at);
        const due = await order('refund_pending');
        await refund(due, await payment(due), 'pending', 'bank_transfer', at);
      }
      const all = (await attention()).items.map((item) => item.id);
      expect(all).toHaveLength(6);

      const pages: string[][] = [];
      let cursor: string | null = '';
      while (cursor !== null) {
        const page = await attention(`?limit=2${cursor === '' ? '' : `&cursor=${cursor}`}`);
        pages.push(page.items.map((item) => item.id));
        cursor = page.nextCursor;
      }
      expect(pages).toEqual([all.slice(0, 2), all.slice(2, 4), all.slice(4)]);

      const first = await attention('?limit=2');
      for (const table of [shipments, refunds, fiscalReceipts]) {
        await database.db.delete(table).where(eq(table.id, all[0] ?? ''));
      }
      const second = await attention(`?limit=2&cursor=${first.nextCursor ?? ''}`);
      expect(second.items.map((item) => item.id)).toEqual(all.slice(2, 4));
    });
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

  it('calls fabric sold out when its smallest cut is over 3 metres and longer than the rest (#571)', async () => {
    const tooShort = await variant({ onHand: 40, minQuantity: 50 });
    await variant({ onHand: 45 });
    await variant({ onHand: 50, minQuantity: 50 });

    const { stock } = await overview();

    expect(stock.soldOut.items.map((item) => item.sku)).toEqual([tooShort.sku]);
    expect(stock.low.count).toBe(0);
  });

  it('puts the sold-out variants most people wait for first (#751)', async () => {
    const nobody = await variant({ onHand: 0 });
    const wanted = await variant({ onHand: 0 });
    await database.db.insert(backInStockRequests).values(
      ['one@example.com', 'two@example.com'].map((email) => ({
        variantId: wanted.id,
        email,
        locale: 'uk' as const,
      })),
    );

    const { soldOut } = (await overview()).stock;

    expect(soldOut.items.map(({ sku, waiting }) => [sku, waiting])).toEqual([
      [wanted.sku, 2],
      [nobody.sku, 0],
    ]);
    const product = await get('admin', `/admin/products/${soldOut.items[0]?.productId ?? ''}`);
    expect(adminProductSchema.parse(product.json()).variants).toMatchObject([{ waiting: 2 }]);
  });

  it('names at most 20 variants and counts them all', async () => {
    for (let count = 0; count < 21; count += 1) await variant({ onHand: 0 });
    const { soldOut } = (await overview()).stock;
    expect(soldOut.count).toBe(21);
    expect(soldOut.items).toHaveLength(20);
  });

  it('answers with more sold-out variants than a query takes parameters (#799)', async () => {
    const wanted = await variant({ onHand: 0 });
    await database.db
      .insert(backInStockRequests)
      .values({ variantId: wanted.id, email: 'one@example.com', locale: 'uk' });
    await database.db.execute(sql`
      WITH more AS (
        INSERT INTO product_variants (id, product_id, sku, price_amount)
        SELECT uuidv7(), (SELECT product_id FROM product_variants WHERE id = ${wanted.id}), 'MORE-' || n, 9000
        FROM generate_series(1, 65535) n
        RETURNING id
      )
      INSERT INTO stock_levels (variant_id) SELECT id FROM more
    `);

    const { soldOut } = (await overview()).stock;

    expect(soldOut.count).toBe(65_536);
    expect(soldOut.items).toHaveLength(20);
    expect(soldOut.items[0]).toMatchObject({ sku: wanted.sku, waiting: 1 });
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

  // Midnight in Kyiv is 22:00 UTC in winter and 21:00 in summer.
  it.each([
    ['23 hours, spring', '2026-03-28T22:00:00Z', '2026-03-29T21:00:00Z', '2026-03-29'],
    ['25 hours, autumn', '2026-10-24T21:00:00Z', '2026-10-25T22:00:00Z', '2026-10-25'],
  ])('counts a day of %s from midnight to midnight (#571)', async (_case, start, end, day) => {
    const from = Date.parse(start);
    const to = Date.parse(end);
    for (const at of [from - 1000, from, to - 1000, to]) {
      await order('paid', { placedAt: new Date(at) });
    }

    const days = await app.get(SalesReader).byDay(3, new Date(to + 60_000));

    expect(days.map((found) => found.orders)).toEqual([1, 2, 1]);
    expect(days[1]?.day).toBe(day);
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
