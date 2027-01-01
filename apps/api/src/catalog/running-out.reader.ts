import { Inject, Injectable } from '@nestjs/common';
import {
  localizedTextSchema,
  LOW_FABRIC_QUANTITY,
  measureSchema,
  OVERVIEW_STOCK_ITEMS,
  variantAttributesSchema,
} from '@shop/contracts';
import type { AdminOverview } from '@shop/contracts';
import { sql } from 'drizzle-orm';
import { z } from 'zod';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { resolveText } from './store-catalog.service.js';

const rowSchema = z.object({
  sold_out: z.boolean(),
  total: z.coerce.number().int(),
  product_id: z.uuid(),
  name: localizedTextSchema,
  sku: z.string(),
  attributes: variantAttributesSchema,
  measure: measureSchema,
  available: z.int(),
  waiting: z.coerce.number().int(),
});

/** The overview's stock lists (#493). */
@Injectable()
export class RunningOutReader {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(InventoryService) private readonly inventory: InventoryService,
  ) {}

  /**
   * Variants on sale that run out, the emptiest first, and among equals the latest change first.
   * One with less than its smallest cut left is sold out, however long that cut is (#571); those
   * most people wait for come first (#751). Postgres counts and picks them: a shop can have more
   * sold-out variants than one query takes parameters (#799).
   */
  async lists(): Promise<AdminOverview['stock']> {
    const result = await this.db.execute(sql`
      WITH running_out AS (
        SELECT v.id, v.product_id, p.name, v.sku, v.attributes, v.measure,
          stock.available, stock.changed_at, coalesce(w.people, 0) AS waiting,
          stock.available < v.min_quantity AS sold_out
        FROM product_variants v
        JOIN products p ON p.id = v.product_id AND p.status = 'active' AND p.deleted_at IS NULL
        JOIN categories c ON c.id = p.category_id AND c.deleted_at IS NULL
        JOIN (${this.inventory.availableQuantities()}) stock ON stock.variant_id = v.id
        LEFT JOIN (
          SELECT variant_id, count(*) AS people FROM back_in_stock_requests
          WHERE notified_at IS NULL GROUP BY variant_id
        ) w ON w.variant_id = v.id
        WHERE v.deleted_at IS NULL AND (
          stock.available < v.min_quantity
          OR (v.measure = 'length' AND stock.available < ${LOW_FABRIC_QUANTITY})
        )
      ), placed AS (
        SELECT *, count(*) OVER (PARTITION BY sold_out) AS total,
          row_number() OVER (
            PARTITION BY sold_out
            ORDER BY CASE WHEN sold_out THEN waiting END DESC, available, changed_at DESC, id DESC
          ) AS place
        FROM running_out
      )
      SELECT sold_out, total, product_id, name, sku, attributes, measure, available, waiting
      FROM placed WHERE place <= ${OVERVIEW_STOCK_ITEMS} ORDER BY place
    `);
    const rows = z.array(rowSchema).parse(result.rows);
    const list = (soldOut: boolean) => {
      const listed = rows.filter((row) => row.sold_out === soldOut);
      return {
        count: listed[0]?.total ?? 0,
        items: listed.map(({ product_id, name, sku, attributes, measure, available, waiting }) => ({
          productId: product_id,
          productName: resolveText(name, 'uk'),
          sku,
          attributes,
          measure,
          available,
          waiting,
        })),
      };
    };
    return { low: list(false), soldOut: list(true) };
  }
}
