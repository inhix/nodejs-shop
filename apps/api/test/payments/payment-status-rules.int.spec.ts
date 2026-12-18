import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { PAYMENT_STATUSES } from '@shop/contracts';
import type { PaymentStatus } from '@shop/contracts';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { categories, products, productVariants } from '../../src/catalog/catalog.schema.js';
import { OrdersService } from '../../src/orders/orders.service.js';
import {
  canChangePaymentStatus,
  paymentStatusTransitionKeys,
} from '../../src/payments/payment-status-rules.js';
import { payments } from '../../src/payments/payments.schema.js';
import { OutboxService } from '../../src/platform/outbox/outbox.service.js';
import { CHECK_VIOLATION, pgError, rejection, startMigratedDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

const MIGRATION = new URL('../../migrations/0051_payments_status_trigger.sql', import.meta.url);

// The payment status rules the database keeps even for writes that skip the code, like the
// orders' trigger (orders-status-rules.int.spec.ts). The table is PAYMENT_STATUS_TRANSITIONS.
describe('payment status rules (real Postgres)', () => {
  let database: MigratedDatabase;
  let variantId: string;

  beforeAll(async () => {
    database = await startMigratedDatabase();
    const [category] = await database.db
      .insert(categories)
      .values({ slug: `cat-${randomUUID()}`, name: { uk: 'Взуття' } })
      .returning();
    const [product] = await database.db
      .insert(products)
      .values({ categoryId: category?.id ?? '', slug: `p-${randomUUID()}`, name: { uk: 'Кеди' } })
      .returning();
    const [variant] = await database.db
      .insert(productVariants)
      .values({ productId: product?.id ?? '', sku: `SKU-${randomUUID()}`, priceAmount: 1_000 })
      .returning();
    variantId = variant?.id ?? '';
  });

  afterAll(async () => {
    await database.stop();
  });

  /**
   * A new card order. Each payment gets its own order, because an order counts at most one
   * succeeded payment (payments_one_counted_per_order).
   */
  async function newOrder(): Promise<string> {
    const placed = await database.db.transaction((tx) =>
      new OrdersService(database.db, new OutboxService(database.db)).placeOrder(
        {
          userId: null,
          paymentMethod: 'card',
          customer: {
            email: 'olena@example.com',
            phone: '+380501234567',
            lastName: 'Коваль',
            firstName: 'Олена',
            paternalName: null,
          },
          locale: 'uk',
          lines: [
            {
              variantId,
              productName: { uk: 'Кеди' },
              sku: 'SNK',
              attributes: {},
              unitPriceAmount: 1_000,
              quantity: 1,
            },
          ],
          discountAmount: 0,
          shippingAmount: 0,
          paymentDueAt: new Date(Date.now() + 30 * 60_000),
        },
        tx,
      ),
    );
    return placed.id;
  }

  /** A card attempt inserted at `status` (inserts are not checked; fixtures rely on that). */
  async function paymentAt(status: PaymentStatus): Promise<string> {
    const [row] = await database.db
      .insert(payments)
      .values({
        orderId: await newOrder(),
        method: 'card',
        provider: 'monobank',
        providerRef: `inv-${randomUUID()}`,
        status,
        amount: 1_000,
        currency: 'UAH',
        idempotencyKey: randomUUID(),
        expiresAt: new Date(Date.now() + 20 * 60_000),
      })
      .returning({ id: payments.id });
    if (row === undefined) throw new Error('No payment');
    return row.id;
  }

  /** Whether the change is accepted; tried in a transaction that is always rolled back. */
  async function accepted(id: string, to: PaymentStatus): Promise<boolean> {
    const client = await database.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('UPDATE payments SET status = $1 WHERE id = $2', [to, id]);
      return true;
    } catch (error) {
      if (pgError(error)?.code !== CHECK_VIOLATION) throw error;
      return false;
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }

  it('allows exactly the changes in PAYMENT_STATUS_TRANSITIONS, and repeats', async () => {
    const wrong: string[] = [];
    for (const from of PAYMENT_STATUSES) {
      const id = await paymentAt(from);
      for (const to of PAYMENT_STATUSES) {
        const ok = await accepted(id, to);
        if (ok !== canChangePaymentStatus(from, to)) wrong.push(`${from} -> ${to}: ${String(ok)}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('the trigger lists the same changes as the code', () => {
    const listed = [...readFileSync(MIGRATION, 'utf8').matchAll(/'([a-z_]+:[a-z_]+)'/g)].map(
      (match) => match[1],
    );
    expect(listed).toEqual(paymentStatusTransitionKeys());
  });

  it('names its rule when it refuses', async () => {
    const id = await paymentAt('succeeded');
    const refused = await rejection(
      database.db.update(payments).set({ status: 'failed' }).where(eq(payments.id, id)),
    );
    expect(refused).toEqual({ code: CHECK_VIOLATION, constraint: 'payments_status_change' });
  });

  it('accepts a success with its excess reason and settlement in one write, or in two', async () => {
    const together = await paymentAt('processing');
    await database.db
      .update(payments)
      .set({ status: 'succeeded', excessReason: 'duplicate', settledAt: sql`now()` })
      .where(eq(payments.id, together));

    const apart = await paymentAt('processing');
    await database.db
      .update(payments)
      .set({ status: 'succeeded', settledAt: sql`now()` })
      .where(eq(payments.id, apart));
    await database.db
      .update(payments)
      .set({ status: 'succeeded', excessReason: 'order_not_payable' })
      .where(eq(payments.id, apart));

    const rows = await database.db
      .select({ status: payments.status, excessReason: payments.excessReason })
      .from(payments)
      .where(sql`${payments.id} IN (${together}, ${apart})`);
    expect(rows.map((row) => row.status)).toEqual(['succeeded', 'succeeded']);
  });
});
