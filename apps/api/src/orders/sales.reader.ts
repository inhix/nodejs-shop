import { Inject, Injectable } from '@nestjs/common';
import type { Measure, OrderStatus } from '@shop/contracts';
import { and, eq, sql } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { orderItems, orders } from './orders.schema.js';

/**
 * Orders that count as sales (#493): paid by card, or accepted with cash on delivery, and neither
 * given back nor cancelled since.
 */
const SALE_STATUSES: readonly OrderStatus[] = [
  'paid',
  'confirmed',
  'fulfilling',
  'shipped',
  'delivered',
  'completed',
];

/** `IN (…)` for the statuses above. */
const SOLD = sql`${orders.status} IN (${sql.join(
  SALE_STATUSES.map((status) => sql`${status}`),
  sql`, `,
)})`;

/** Midnight in Kyiv, `daysAgo` days before `now`, as a time without a zone. */
const kyivMidnight = (now: Date, daysAgo: number) =>
  sql`date_trunc('day', ${now.toISOString()}::timestamptz AT TIME ZONE 'Europe/Kyiv') - make_interval(days => ${daysAgo}::int)`;

export interface DaySales {
  /** The Kyiv day the orders were placed, `YYYY-MM-DD`. */
  readonly day: string;
  readonly orders: number;
  /** Kopiykas: the goods after discounts, without delivery. */
  readonly amount: number;
}

export interface VariantSales {
  readonly variantId: string;
  /** How it was counted when it was bought. */
  readonly measure: Measure;
  /** Pieces, or 10 cm steps of fabric. */
  readonly quantity: number;
  /** Kopiykas at the prices paid, before the order's discount code. */
  readonly amount: number;
}

/** What the shop sold, for staff's overview and reports (#493). */
@Injectable()
export class SalesReader {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  /** Each of the last `days` days in Kyiv, today included, oldest first; quiet days are zeros. */
  async byDay(days: number, now = new Date()): Promise<DaySales[]> {
    // Midnight in Kyiv, not in UTC: `AT TIME ZONE` turns the local time into the moment it was.
    const { rows } = await this.db.execute<{ day: string; orders: number; amount: string }>(sql`
      SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
             count(${orders.id})::int AS orders,
             coalesce(sum(${orders.subtotalAmount} - ${orders.discountAmount}), 0)::text AS amount
      FROM generate_series(
             ${kyivMidnight(now, days - 1)},
             ${kyivMidnight(now, 0)},
             interval '1 day'
           ) AS d(day)
      LEFT JOIN ${orders}
        ON ${orders.createdAt} >= d.day AT TIME ZONE 'Europe/Kyiv'
       AND ${orders.createdAt} < (d.day + interval '1 day') AT TIME ZONE 'Europe/Kyiv'
       AND ${SOLD}
      GROUP BY d.day
      ORDER BY d.day
    `);
    return rows.map((row) => ({ day: row.day, orders: row.orders, amount: Number(row.amount) }));
  }

  /** What sold over the same days, samples left out (ADR 0034), in no particular order. */
  async byVariant(days: number, now = new Date()): Promise<VariantSales[]> {
    return this.db
      .select({
        variantId: orderItems.variantId,
        measure: orderItems.measure,
        quantity: sql<string>`sum(${orderItems.quantity})`.mapWith(Number),
        amount: sql<string>`sum(${orderItems.lineTotalAmount})`.mapWith(Number),
      })
      .from(orders)
      .innerJoin(orderItems, eq(orderItems.orderId, orders.id))
      .where(
        and(
          SOLD,
          eq(orderItems.kind, 'product'),
          sql`${orders.createdAt} >= (${kyivMidnight(now, days - 1)}) AT TIME ZONE 'Europe/Kyiv'`,
        ),
      )
      .groupBy(orderItems.variantId, orderItems.measure);
  }
}
