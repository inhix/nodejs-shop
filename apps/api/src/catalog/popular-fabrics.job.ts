import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { z } from 'zod';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { OrdersService } from '../orders/orders.service.js';
import type { JobHandler } from '../platform/queue/job-handler.js';

/** ADR 0036: older purchases no longer make a fabric popular. */
export const POPULAR_FABRIC_DAYS = 90;

const HOUR_MS = 60 * 60 * 1000;

/** Counts each fabric's buyers again, every hour. Idempotent. */
@Injectable()
export class PopularFabricsJob implements JobHandler<Record<string, never>> {
  readonly queue = 'housekeeping';
  readonly name = 'catalog.count_popular_fabrics';
  readonly schema = z.object({}).strict();
  readonly schedule = { everyMs: HOUR_MS };

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(OrdersService) private readonly orders: OrdersService,
  ) {}

  /** One statement, so the storefront never sees a half-written count. */
  async handle(): Promise<void> {
    await this.db.execute(sql`
      WITH counted AS (
        -- One customer counts once per fabric, whatever the colours, metres or repeat buys.
        SELECT v.product_id, count(DISTINCT b.customer)::int AS buyers
        FROM (${this.orders.fabricBuyers(POPULAR_FABRIC_DAYS)}) b
        JOIN product_variants v ON v.id = b.variant_id
        GROUP BY v.product_id
      ), gone AS (
        DELETE FROM product_popularity p
        WHERE NOT EXISTS (SELECT 1 FROM counted c WHERE c.product_id = p.product_id)
      )
      INSERT INTO product_popularity (product_id, buyers)
      SELECT c.product_id, c.buyers FROM counted c ORDER BY c.product_id
      ON CONFLICT (product_id) DO UPDATE SET buyers = excluded.buyers, updated_at = now()
    `);
  }
}
