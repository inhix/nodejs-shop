import { randomUUID } from 'node:crypto';

import { ORDER_STATUSES } from '@shop/contracts';
import type { OrderStatus } from '@shop/contracts';
import { eq } from 'drizzle-orm';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  categories,
  inventoryReservations,
  orderItems,
  orders,
  orderStatusHistory,
  products,
  productVariants,
  stockLevels,
} from '../../src/database/schema.js';
import {
  CHECK_VIOLATION,
  FOREIGN_KEY_VIOLATION,
  pgError,
  rejection,
  RESTRICT_VIOLATION,
  startMigratedDatabase,
  UNIQUE_VIOLATION,
} from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';
import { reachablePositions } from '../support/order-states.js';

type NewOrder = typeof orders.$inferInsert;

const CARD_ORDER: NewOrder = {
  status: 'pending_payment',
  paymentMethod: 'card',
  customerEmail: 'olena@example.com',
  customerPhone: '+380501234567',
  customerLastName: 'Коваль',
  customerFirstName: 'Олена',
  subtotalAmount: 250_000,
  totalAmount: 250_000,
  paymentDueAt: new Date(Date.now() + 15 * 60_000),
};

const COD_ORDER: NewOrder = {
  ...CARD_ORDER,
  status: 'confirmed',
  paymentMethod: 'cod',
  shippingAmount: 7_000,
  discountAmount: 10_000,
  totalAmount: 247_000,
  paymentDueAt: null,
};

describe('orders and inventory schema (real Postgres)', () => {
  let database: MigratedDatabase;
  let counter = 0;
  const db = () => database.db;
  const unique = (prefix: string) => `${prefix}-${String((counter += 1))}`;

  async function variant() {
    const [category] = await db()
      .insert(categories)
      .values({ slug: unique('cat'), name: { uk: 'Взуття' } })
      .returning();
    if (category === undefined) throw new Error('No category');
    const [product] = await db()
      .insert(products)
      .values({ categoryId: category.id, slug: unique('product'), name: { uk: 'Кросівки' } })
      .returning();
    if (product === undefined) throw new Error('No product');
    const [row] = await db()
      .insert(productVariants)
      .values({ productId: product.id, sku: unique('SKU'), priceAmount: 125_000 })
      .returning();
    if (row === undefined) throw new Error('No variant');
    return row;
  }

  async function order(values: Partial<NewOrder> = {}) {
    const [row] = await db()
      .insert(orders)
      .values({
        ...CARD_ORDER,
        // A guest order carries its own token hash; a customer's has none (#165).
        accessTokenHash: values.userId == null ? randomUUID() : null,
        ...values,
      })
      .returning();
    if (row === undefined) throw new Error('No order');
    return row;
  }

  async function stocked(onHand: number) {
    const row = await variant();
    await db().insert(stockLevels).values({ variantId: row.id, onHand });
    return row;
  }

  beforeAll(async () => {
    database = await startMigratedDatabase();
  });

  afterAll(async () => {
    await database.stop();
  });

  it('stores card and COD orders with items, history, stock and reservations', async () => {
    const shoe = await stocked(5);
    const card = await order();
    const cod = await order(COD_ORDER);
    // Not exact numbers: a rejected insert in another test uses one up (#113, D13). That the
    // sequence starts at 100001 is pinned by schema-in-database.int.spec.ts.
    expect(card.number).toBeGreaterThanOrEqual(100_001);
    expect(cod.number).toBe(card.number + 1);

    await db()
      .insert(orderItems)
      .values({
        orderId: card.id,
        variantId: shoe.id,
        productName: { uk: 'Кросівки', en: 'Sneakers' },
        sku: shoe.sku,
        variantAttributes: { size: '42' },
        unitPriceAmount: 125_000,
        quantity: 2,
        lineTotalAmount: 250_000,
      });
    await db()
      .insert(orderStatusHistory)
      .values([
        {
          orderId: card.id,
          toStatus: 'pending_payment',
          event: 'order_placed',
          actorType: 'customer',
        },
        {
          orderId: card.id,
          fromStatus: 'pending_payment',
          toStatus: 'paid',
          event: 'payment_succeeded',
          actorType: 'system',
        },
      ]);
    await db()
      .insert(inventoryReservations)
      .values({ orderId: card.id, variantId: shoe.id, quantity: 2 });
    await db().update(stockLevels).set({ reserved: 2 }).where(eq(stockLevels.variantId, shoe.id));

    const [stock] = await db().select().from(stockLevels).where(eq(stockLevels.variantId, shoe.id));
    expect(stock).toMatchObject({ onHand: 5, reserved: 2 });
  });

  it('accepts every status in the contracts list, reached through the state machine', async () => {
    // An order is placed at its first status and moved from there (#113, D4); every path is
    // tried in orders-status-rules.int.spec.ts.
    const reached = new Set<string>();
    for (const { start, steps } of reachablePositions().values()) {
      const placed = await order(start.paymentMethod === 'cod' ? COD_ORDER : {});
      for (const step of steps) {
        await db()
          .update(orders)
          .set({
            status: step.status,
            paymentMethod: step.paymentMethod,
            ...(step.paymentMethod === 'cod' ? { paymentDueAt: null } : {}),
          })
          .where(eq(orders.id, placed.id));
      }
      const [stored] = await db().select().from(orders).where(eq(orders.id, placed.id));
      reached.add(stored?.status ?? '');
    }
    expect([...reached].sort()).toEqual([...ORDER_STATUSES].sort());
  });

  it('rejects a status outside the state machine', async () => {
    expect(await rejection(order({ status: 'shipped_maybe' as unknown as OrderStatus }))).toEqual({
      code: CHECK_VIOLATION,
      constraint: 'orders_status_valid',
    });
  });

  it('rejects totals that do not add up', async () => {
    expect(await rejection(order({ totalAmount: 249_999 }))).toEqual({
      code: CHECK_VIOLATION,
      constraint: 'orders_total_adds_up',
    });
    // Adds up, but the discount is larger than what is being bought.
    expect(
      await rejection(
        order({ subtotalAmount: 100, discountAmount: 200, shippingAmount: 300, totalAmount: 200 }),
      ),
    ).toEqual({ code: CHECK_VIOLATION, constraint: 'orders_discount_within_subtotal' });
  });

  it('rejects a payment deadline on a COD order', async () => {
    expect(await rejection(order({ ...COD_ORDER, paymentDueAt: new Date() }))).toEqual({
      code: CHECK_VIOLATION,
      constraint: 'orders_payment_due_card_only',
    });
  });

  it('rejects a phone outside E.164 and an email that is not lower-case', async () => {
    expect(await rejection(order({ customerPhone: '0501234567' }))).toEqual({
      code: CHECK_VIOLATION,
      constraint: 'orders_customer_phone_e164',
    });
    expect(await rejection(order({ customerEmail: 'Olena@Example.com' }))).toEqual({
      code: CHECK_VIOLATION,
      constraint: 'orders_customer_email_format',
    });
  });

  it('rejects order items with no quantity, a wrong line total or a repeated variant', async () => {
    const shoe = await variant();
    const target = await order();
    const item = {
      orderId: target.id,
      variantId: shoe.id,
      productName: { uk: 'Кросівки' },
      sku: shoe.sku,
      variantAttributes: { size: '42' },
      unitPriceAmount: 125_000,
      quantity: 1,
      lineTotalAmount: 125_000,
    };
    expect(
      await rejection(
        db()
          .insert(orderItems)
          .values({ ...item, quantity: 0, lineTotalAmount: 0 }),
      ),
    ).toEqual({ code: CHECK_VIOLATION, constraint: 'order_items_quantity_positive' });
    expect(
      await rejection(
        db()
          .insert(orderItems)
          .values({ ...item, quantity: 2 }),
      ),
    ).toEqual({ code: CHECK_VIOLATION, constraint: 'order_items_line_total_adds_up' });
    await db().insert(orderItems).values(item);
    expect(await rejection(db().insert(orderItems).values(item))).toEqual({
      code: UNIQUE_VIOLATION,
      constraint: 'order_items_order_variant_unique',
    });
  });

  it('keeps the status history consistent with the state machine', async () => {
    const target = await order();
    const row = { orderId: target.id, actorType: 'system' as const };
    expect(
      await rejection(
        db()
          .insert(orderStatusHistory)
          .values({ ...row, toStatus: 'lost' as unknown as OrderStatus, event: 'order_placed' }),
      ),
    ).toEqual({ code: CHECK_VIOLATION, constraint: 'order_status_history_to_status_valid' });
    // Only the order being placed may have no previous status.
    expect(
      await rejection(
        db()
          .insert(orderStatusHistory)
          .values({ ...row, toStatus: 'paid', event: 'payment_succeeded' }),
      ),
    ).toEqual({ code: CHECK_VIOLATION, constraint: 'order_status_history_first_row' });
    expect(
      await rejection(
        db()
          .insert(orderStatusHistory)
          .values({ ...row, fromStatus: 'paid', toStatus: 'paid', event: 'payment_succeeded' }),
      ),
    ).toEqual({ code: CHECK_VIOLATION, constraint: 'order_status_history_status_changes' });
  });

  it('never lets stock go negative or reserve more than is on hand', async () => {
    const shoe = await variant();
    expect(
      await rejection(db().insert(stockLevels).values({ variantId: shoe.id, onHand: -1 })),
    ).toEqual({
      code: CHECK_VIOLATION,
      constraint: 'stock_levels_on_hand_non_negative',
    });
    expect(
      await rejection(
        db().insert(stockLevels).values({ variantId: shoe.id, onHand: 1, reserved: 2 }),
      ),
    ).toEqual({ code: CHECK_VIOLATION, constraint: 'stock_levels_reserved_within_on_hand' });
  });

  it('reserves only stocked variants, once per order, in positive quantities', async () => {
    const target = await order();
    const unstocked = await variant();
    expect(
      await rejection(
        db()
          .insert(inventoryReservations)
          .values({ orderId: target.id, variantId: unstocked.id, quantity: 1 }),
      ),
    ).toEqual({
      code: FOREIGN_KEY_VIOLATION,
      constraint: 'inventory_reservations_variant_id_stock_levels_variant_id_fk',
    });
    const shoe = await stocked(3);
    const reservation = { orderId: target.id, variantId: shoe.id, quantity: 1 };
    expect(
      await rejection(
        db()
          .insert(inventoryReservations)
          .values({ ...reservation, quantity: 0 }),
      ),
    ).toEqual({ code: CHECK_VIOLATION, constraint: 'inventory_reservations_quantity_positive' });
    await db().insert(inventoryReservations).values(reservation);
    expect(await rejection(db().insert(inventoryReservations).values(reservation))).toEqual({
      code: UNIQUE_VIOLATION,
      constraint: 'inventory_reservations_order_variant_unique',
    });
  });

  it('refuses to delete a stocked variant, an ordered variant or an order with items', async () => {
    const stockedShoe = await stocked(1);
    expect(
      await rejection(db().delete(productVariants).where(eq(productVariants.id, stockedShoe.id))),
    ).toEqual({
      code: RESTRICT_VIOLATION,
      constraint: 'stock_levels_variant_id_product_variants_id_fk',
    });

    const orderedShoe = await variant();
    const target = await order();
    await db()
      .insert(orderItems)
      .values({
        orderId: target.id,
        variantId: orderedShoe.id,
        productName: { uk: 'Кросівки' },
        sku: orderedShoe.sku,
        variantAttributes: { size: '42' },
        unitPriceAmount: 1,
        quantity: 1,
        lineTotalAmount: 1,
      });
    expect(
      await rejection(db().delete(productVariants).where(eq(productVariants.id, orderedShoe.id))),
    ).toEqual({
      code: RESTRICT_VIOLATION,
      constraint: 'order_items_variant_id_product_variants_id_fk',
    });
    expect(await rejection(db().delete(orders).where(eq(orders.id, target.id)))).toEqual({
      code: RESTRICT_VIOLATION,
      constraint: 'order_items_order_id_orders_id_fk',
    });
  });

  it('lets only one of two concurrent checkouts reserve the last unit', async () => {
    const shoe = await stocked(1);
    const clients = [new Client(database.url), new Client(database.url)];
    await Promise.all(clients.map((client) => client.connect()));
    try {
      // Each checkout reserves and commits in its own transaction; the row lock makes the
      // second wait for the first, then re-check `reserved <= on_hand` against the new row.
      const outcomes = await Promise.allSettled(
        clients.map(async (client) => {
          await client.query('BEGIN');
          try {
            await client.query(
              'UPDATE stock_levels SET reserved = reserved + 1 WHERE variant_id = $1',
              [shoe.id],
            );
            await client.query('COMMIT');
          } catch (error) {
            await client.query('ROLLBACK');
            throw error;
          }
        }),
      );
      expect(outcomes.map((outcome) => outcome.status).sort()).toEqual(['fulfilled', 'rejected']);
      const failed = outcomes.find((outcome) => outcome.status === 'rejected');
      expect(pgError(failed?.reason)).toEqual({
        code: CHECK_VIOLATION,
        constraint: 'stock_levels_reserved_within_on_hand',
      });
    } finally {
      await Promise.all(clients.map((client) => client.end()));
    }
    const [stock] = await db().select().from(stockLevels).where(eq(stockLevels.variantId, shoe.id));
    expect(stock).toMatchObject({ onHand: 1, reserved: 1 });
  });
});
