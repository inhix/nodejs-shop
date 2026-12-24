import { Inject, Injectable } from '@nestjs/common';
import type { OrderStatus } from '@shop/contracts';
import { sql } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { orders } from './orders.schema.js';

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

export interface DaySales {
  /** The Kyiv day the orders were placed, `YYYY-MM-DD`. */
  readonly day: string;
  readonly orders: number;
  /** Kopiykas: the goods after discounts, without delivery. */
  readonly amount: number;
}

/** What the shop sold, for staff's overview and reports (#493). */
@Injectable()
export class SalesReader {
  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  /** Each of the last `days` days in Kyiv, today included, oldest first; quiet days are zeros. */
  async byDay(days: number): Promise<DaySales[]> {
    const statuses = sql.join(
      SALE_STATUSES.map((status) => sql`${status}`),
      sql`, `,
    );
    // Midnight in Kyiv, not in UTC: `AT TIME ZONE` turns the local time into the moment it was.
    const { rows } = await this.db.execute<{ day: string; orders: number; amount: string }>(sql`
      SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
             count(${orders.id})::int AS orders,
             coalesce(sum(${orders.subtotalAmount} - ${orders.discountAmount}), 0)::text AS amount
      FROM generate_series(
             date_trunc('day', now() AT TIME ZONE 'Europe/Kyiv') - make_interval(days => ${days - 1}::int),
             date_trunc('day', now() AT TIME ZONE 'Europe/Kyiv'),
             interval '1 day'
           ) AS d(day)
      LEFT JOIN ${orders}
        ON ${orders.createdAt} >= d.day AT TIME ZONE 'Europe/Kyiv'
       AND ${orders.createdAt} < (d.day + interval '1 day') AT TIME ZONE 'Europe/Kyiv'
       AND ${orders.status} IN (${statuses})
      GROUP BY d.day
      ORDER BY d.day
    `);
    return rows.map((row) => ({ day: row.day, orders: row.orders, amount: Number(row.amount) }));
  }
}
