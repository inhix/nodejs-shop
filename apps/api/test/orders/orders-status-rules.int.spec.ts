import { randomUUID } from 'node:crypto';

import { ORDER_STATUSES, PAYMENT_METHODS } from '@shop/contracts';
import type { OrderStatus, PaymentMethod, VariantAttributes } from '@shop/contracts';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialStatus } from '../../src/orders/order-state-machine.js';
import { HISTORY_STEPS } from '../../src/orders/orders.schema.js';
import {
  categories,
  orderItems,
  orders,
  orderStatusHistory,
  products,
  productVariants,
  users,
} from '../../src/database/schema.js';
import { positionKey, reachablePositions, stepsFrom } from '../support/order-states.js';
import type { OrderPosition } from '../support/order-states.js';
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

const INSUFFICIENT_PRIVILEGE = '42501';

type NewOrder = typeof orders.$inferInsert;

function newOrder(paymentMethod: PaymentMethod, values: Partial<NewOrder> = {}): NewOrder {
  return {
    status: initialStatus(paymentMethod),
    paymentMethod,
    customerEmail: 'olena@example.com',
    customerPhone: '+380501234567',
    customerLastName: 'Коваль',
    customerFirstName: 'Олена',
    subtotalAmount: 100_000,
    totalAmount: 100_000,
    paymentDueAt: paymentMethod === 'card' ? new Date(Date.now() + 15 * 60_000) : null,
    // A guest order carries its own token hash; a customer's has none (#165).
    accessTokenHash: values.userId == null ? randomUUID() : null,
    ...values,
  };
}

// The order rules the database keeps even for writes that skip the code (#113: D3, D4, D5, D10,
// D11, D12). The state machine itself is tested in order-state-machine.spec.ts.
describe('order status rules (real Postgres)', () => {
  let database: MigratedDatabase;
  let counter = 0;
  const db = () => database.db;
  const unique = (prefix: string) => `${prefix}-${String((counter += 1))}`;

  async function insertOrder(values: NewOrder) {
    const [row] = await db().insert(orders).values(values).returning();
    if (row === undefined) throw new Error('No order');
    return row;
  }

  /** An order placed and moved to `position` through the state machine's own steps. */
  async function orderAt(position: OrderPosition) {
    const path = reachablePositions().get(positionKey(position));
    if (path === undefined) throw new Error(`Unreachable: ${positionKey(position)}`);
    const order = await insertOrder(newOrder(path.start.paymentMethod));
    for (const step of path.steps) {
      await db()
        .update(orders)
        .set({
          status: step.status,
          paymentMethod: step.paymentMethod,
          ...(step.paymentMethod === 'cod' ? { paymentDueAt: null } : {}),
        })
        .where(eq(orders.id, order.id));
    }
    return order;
  }

  /** Whether an update is accepted; tried in a transaction that is always rolled back. */
  async function accepted(statement: string, values: unknown[]): Promise<boolean> {
    const client = await database.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(statement, values);
      return true;
    } catch (error) {
      if (pgError(error)?.code !== CHECK_VIOLATION) throw error;
      return false;
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }

  async function user() {
    const [row] = await db()
      .insert(users)
      .values({
        email: `${unique('user')}@example.com`,
        passwordHash: 'hash',
        firstName: 'Олена',
        lastName: 'Коваль',
      })
      .returning();
    if (row === undefined) throw new Error('No user');
    return row;
  }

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
      .values({ productId: product.id, sku: unique('SKU'), priceAmount: 100_000 })
      .returning();
    if (row === undefined) throw new Error('No variant');
    return row;
  }

  beforeAll(async () => {
    database = await startMigratedDatabase();
  });

  afterAll(async () => {
    await database.stop();
  });

  describe('status changes (D4)', () => {
    it('places an order only at its payment method’s first status', async () => {
      const wrong: string[] = [];
      for (const paymentMethod of PAYMENT_METHODS) {
        for (const status of ORDER_STATUSES) {
          const expected = status === initialStatus(paymentMethod);
          const order = newOrder(paymentMethod, { status });
          const ok = await accepted(
            `INSERT INTO orders (status, payment_method, customer_email, customer_phone,
               customer_last_name, customer_first_name, subtotal_amount, total_amount,
               payment_due_at, access_token_hash)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [
              order.status,
              order.paymentMethod,
              order.customerEmail,
              order.customerPhone,
              order.customerLastName,
              order.customerFirstName,
              order.subtotalAmount,
              order.totalAmount,
              order.paymentDueAt,
              order.accessTokenHash,
            ],
          );
          if (ok !== expected) wrong.push(`${paymentMethod}:${status} ${String(ok)}`);
        }
      }
      expect(wrong).toEqual([]);
    });

    it('allows exactly the changes in TRANSITIONS, from every reachable status', async () => {
      const wrong: string[] = [];
      for (const { steps, start } of reachablePositions().values()) {
        const at = steps.at(-1) ?? start;
        const order = await orderAt(at);
        const allowed = stepsFrom(at).map(positionKey);
        for (const paymentMethod of PAYMENT_METHODS) {
          for (const status of ORDER_STATUSES) {
            if (paymentMethod === at.paymentMethod && status === at.status) continue;
            const expected = allowed.includes(positionKey({ paymentMethod, status }));
            const ok = await accepted(
              `UPDATE orders SET status = $1, payment_method = $2,
                 payment_due_at = CASE WHEN $2 = 'cod' THEN NULL ELSE payment_due_at END
               WHERE id = $3`,
              [status, paymentMethod, order.id],
            );
            if (ok !== expected) {
              wrong.push(`${positionKey(at)} -> ${paymentMethod}:${status} ${String(ok)}`);
            }
          }
        }
      }
      expect(wrong).toEqual([]);
    });

    it('names its own rule when only the trigger refuses', async () => {
      // Each of these passes every CHECK on the table.
      const completed = await orderAt({ paymentMethod: 'card', status: 'completed' });
      expect(
        await rejection(
          db().update(orders).set({ status: 'paid' }).where(eq(orders.id, completed.id)),
        ),
      ).toEqual({ code: CHECK_VIOLATION, constraint: 'orders_status_change' });
      // Cancelling a paid card order would keep the customer's money: it goes to a refund.
      const fulfilling = await orderAt({ paymentMethod: 'card', status: 'fulfilling' });
      expect(
        await rejection(
          db().update(orders).set({ status: 'cancelled' }).where(eq(orders.id, fulfilling.id)),
        ),
      ).toEqual({ code: CHECK_VIOLATION, constraint: 'orders_status_change' });
    });

    it('lets other columns change without a status change', async () => {
      const order = await orderAt({ paymentMethod: 'cod', status: 'shipped' });
      await db()
        .update(orders)
        .set({ status: 'shipped', customerFirstName: 'Оля' })
        .where(eq(orders.id, order.id));
    });
  });

  describe('orders (D3, D10)', () => {
    it.each([
      [
        'a card order waiting for payment with no deadline',
        newOrder('card', { paymentDueAt: null }),
        'orders_payment_due_while_pending',
      ],
      [
        'a COD order waiting for payment',
        newOrder('cod', { status: 'pending_payment' }),
        'orders_card_only_statuses',
      ],
      ['a paid COD order', newOrder('cod', { status: 'paid' }), 'orders_card_only_statuses'],
      [
        'a confirmed card order',
        newOrder('card', { status: 'confirmed' }),
        'orders_cod_only_statuses',
      ],
      [
        'a returned card order',
        newOrder('card', { status: 'returned' }),
        'orders_cod_only_statuses',
      ],
      ['an order in another currency', newOrder('cod', { currency: 'EUR' }), 'orders_currency_uah'],
    ])('refuses %s', async (_case, values, constraint) => {
      expect(await rejection(insertOrder(values))).toEqual({ code: CHECK_VIOLATION, constraint });
    });

    it('refuses switching to COD without clearing the payment deadline', async () => {
      const order = await orderAt({ paymentMethod: 'card', status: 'pending_payment' });
      expect(
        await rejection(
          db()
            .update(orders)
            .set({ status: 'confirmed', paymentMethod: 'cod' })
            .where(eq(orders.id, order.id)),
        ),
      ).toEqual({ code: CHECK_VIOLATION, constraint: 'orders_payment_due_card_only' });
    });

    it.each(['a@', '@example.com', ' olena@example.com', 'olena @example.com', 'a@b@c.ua'])(
      'refuses the email %j on an order and an account',
      async (email) => {
        expect(await rejection(insertOrder(newOrder('cod', { customerEmail: email })))).toEqual({
          code: CHECK_VIOLATION,
          constraint: 'orders_customer_email_format',
        });
        expect(
          await rejection(
            db()
              .insert(users)
              .values({ email, passwordHash: 'hash', firstName: 'О', lastName: 'К' }),
          ),
        ).toEqual({ code: CHECK_VIOLATION, constraint: 'users_email_format' });
      },
    );

    it('takes updated_at from the database clock', async () => {
      const order = await orderAt({ paymentMethod: 'cod', status: 'confirmed' });
      const [now, updated] = await db().transaction(async (tx) => {
        const result = await tx.execute<{ now: Date }>(sql`SELECT now() AS now`);
        const [row] = await tx
          .update(orders)
          .set({ customerFirstName: 'Оля' })
          .where(eq(orders.id, order.id))
          .returning();
        return [new Date(result.rows[0]?.now ?? 0), row?.updatedAt];
      });
      // now() is the transaction's start, so only the database's clock gives this value.
      expect(updated).toEqual(now);
    });

    // The completion job reads it; a stale time would end the return period at delivery (#137).
    it('moves status_changed_at to the database clock on a status change, and only then', async () => {
      const order = await orderAt({ paymentMethod: 'cod', status: 'confirmed' });
      const earlier = new Date('2026-01-01T00:00:00.000Z');
      const statusChangedAt = async () => {
        const [row] = await db()
          .select({ at: orders.statusChangedAt })
          .from(orders)
          .where(eq(orders.id, order.id));
        return row?.at;
      };

      // A manual fix may set it directly; other columns and the same status leave it alone.
      await db().update(orders).set({ statusChangedAt: earlier }).where(eq(orders.id, order.id));
      await db()
        .update(orders)
        .set({ status: 'confirmed', customerFirstName: 'Оля' })
        .where(eq(orders.id, order.id));
      expect(await statusChangedAt()).toEqual(earlier);

      // A real change takes the database's clock, even when the write passes another time.
      const now = await db().transaction(async (tx) => {
        const result = await tx.execute<{ now: Date }>(sql`SELECT now() AS now`);
        await tx
          .update(orders)
          .set({ status: 'fulfilling', statusChangedAt: earlier })
          .where(eq(orders.id, order.id));
        return new Date(result.rows[0]?.now ?? 0);
      });
      expect(await statusChangedAt()).toEqual(now);
    });
  });

  describe('accounts (D5)', () => {
    it("links an order to its customer's account and keeps the account while it has orders", async () => {
      const customer = await user();
      const order = await insertOrder(newOrder('cod', { userId: customer.id }));
      expect(order.userId).toBe(customer.id);
      expect(await rejection(db().delete(users).where(eq(users.id, customer.id)))).toEqual({
        code: RESTRICT_VIOLATION,
        constraint: 'orders_user_id_users_id_fk',
      });
      expect(await rejection(insertOrder(newOrder('cod', { userId: randomUUID() })))).toEqual({
        code: FOREIGN_KEY_VIOLATION,
        constraint: 'orders_user_id_users_id_fk',
      });
    });

    it('records only real users as the actor of a status change', async () => {
      const order = await insertOrder(newOrder('cod'));
      expect(
        await rejection(
          db().insert(orderStatusHistory).values({
            orderId: order.id,
            toStatus: 'confirmed',
            event: 'order_placed',
            actorType: 'customer',
            actorId: randomUUID(),
          }),
        ),
      ).toEqual({
        code: FOREIGN_KEY_VIOLATION,
        constraint: 'order_status_history_actor_id_users_id_fk',
      });
    });
  });

  describe('order items (D10, D11)', () => {
    async function item(values: { sku?: string; variantAttributes?: VariantAttributes }) {
      const shoe = await variant();
      const order = await insertOrder(newOrder('cod'));
      return db()
        .insert(orderItems)
        .values({
          orderId: order.id,
          variantId: shoe.id,
          productName: { uk: 'Кросівки' },
          sku: shoe.sku,
          variantAttributes: { size: '42', color: 'чорний' },
          unitPriceAmount: 100_000,
          quantity: 1,
          lineTotalAmount: 100_000,
          ...values,
        })
        .returning();
    }

    it("keeps the variant's attributes as they were at purchase", async () => {
      const [stored] = await item({});
      expect(stored?.variantAttributes).toEqual({ size: '42', color: 'чорний' });
    });

    it('refuses a blank SKU or attributes that are not an object', async () => {
      expect(await rejection(item({ sku: '  ' }))).toEqual({
        code: CHECK_VIOLATION,
        constraint: 'order_items_sku_present',
      });
      expect(
        await rejection(item({ variantAttributes: ['42'] as unknown as VariantAttributes })),
      ).toEqual({ code: CHECK_VIOLATION, constraint: 'order_items_variant_attributes_object' });
    });
  });

  describe('status history (D4)', () => {
    const history = (orderId: string, step: string) => {
      const [from, event, to] = step.split(':');
      return db()
        .insert(orderStatusHistory)
        .values({
          orderId,
          fromStatus: from === '' ? null : (from as OrderStatus),
          event: event ?? '',
          toStatus: to as OrderStatus,
          actorType: 'system',
        });
    };

    it('accepts every step of the state machine', async () => {
      for (const step of HISTORY_STEPS) {
        await history((await insertOrder(newOrder('cod'))).id, step);
      }
    });

    it('refuses a step the state machine cannot take', async () => {
      const order = await insertOrder(newOrder('cod'));
      expect(await rejection(history(order.id, 'completed:refund_completed:paid'))).toEqual({
        code: CHECK_VIOLATION,
        constraint: 'order_status_history_transition_valid',
      });
    });

    it('places an order once', async () => {
      const order = await insertOrder(newOrder('cod'));
      await history(order.id, ':order_placed:confirmed');
      expect(await rejection(history(order.id, ':order_placed:confirmed'))).toEqual({
        code: UNIQUE_VIOLATION,
        constraint: 'order_status_history_one_first_row',
      });
    });

    it.each([
      ['UPDATE', `UPDATE order_status_history SET to_status = 'refunded'`],
      ['DELETE', 'DELETE FROM order_status_history'],
      ['TRUNCATE', 'TRUNCATE order_status_history'],
    ])('is append-only: rejects %s', async (_operation, statement) => {
      const order = await insertOrder(newOrder('cod'));
      await history(order.id, ':order_placed:confirmed');
      const before = await db().select().from(orderStatusHistory);
      await expect(database.pool.query(statement)).rejects.toMatchObject({
        code: INSUFFICIENT_PRIVILEGE,
      });
      expect(await db().select().from(orderStatusHistory)).toEqual(before);
    });
  });
});
