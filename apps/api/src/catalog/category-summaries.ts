import {
  localizedTextSchema,
  MAX_CATEGORY_DEPTH,
  measureSchema,
  STEPS_PER_METRE,
} from '@shop/contracts';
import { sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { z } from 'zod';

import { CURRENT_PRICE_OF_V } from './sale-price.js';

/** One category as `categorySummaries` returns it. The totals are `null` when it is empty. */
export const categorySummaryRowSchema = z.object({
  id: z.uuid(),
  parent_id: z.uuid().nullable(),
  slug: z.string(),
  name: localizedTextSchema,
  sort_order: z.int(),
  image_key: z.string().nullable(),
  product_count: z.coerce.number().int().nullable(),
  measures: z.coerce.number().int().nullable(),
  measure: measureSchema.nullable(),
  price_amount: z.coerce.number().int().nullable(),
  currency: z.string().nullable(),
});

/** The IDs of a category and every category below it, as a subquery. */
export function categoryScope(id: string): SQL {
  return sql`
    WITH RECURSIVE scope AS (
      SELECT c.id, 1 AS level FROM categories c WHERE c.id = ${id}
      UNION ALL
      SELECT c.id, s.level + 1 FROM categories c JOIN scope s ON c.parent_id = s.id
      -- A tree is never deeper; the bound stops a cycle from running forever (#105).
      WHERE c.deleted_at IS NULL AND s.level <= ${MAX_CATEGORY_DEPTH}
    )
    SELECT scope.id FROM scope`;
}

/**
 * Every category with its totals and image (#392). A category counts its own products and those
 * of every category below it. `visible` must match the storefront's cards
 * (`StoreCatalogService.cards`): a category's number is the total its page shows, which the
 * integration tests compare. With `ids`, only those categories, reading only their products.
 * `available` is `InventoryService.availableQuantities()`: the price is the lowest one that can be
 * bought now, or the lowest of all when everything is sold out (#432 Q9).
 */
export function categorySummaries(available: SQL, ids?: readonly string[]): SQL {
  const only =
    ids === undefined
      ? sql``
      : sql`AND c.id = ANY(ARRAY[${sql.join(
          ids.map((id) => sql`${id}`),
          sql`, `,
        )}]::uuid[])`;
  // Per piece, or per metre for fabric, whose stored price is per 10 cm (ADR 0032).
  const price = sql`${CURRENT_PRICE_OF_V} * CASE v.measure WHEN 'length' THEN ${STEPS_PER_METRE} ELSE 1 END`;
  const inStock = sql`stock.available >= v.min_quantity`;
  return sql`
    WITH RECURSIVE tree AS (
      SELECT c.id AS root_id, c.id, 1 AS level FROM categories c WHERE c.deleted_at IS NULL ${only}
      UNION ALL
      SELECT t.root_id, c.id, t.level + 1 FROM categories c JOIN tree t ON c.parent_id = t.id
      -- A tree is never deeper; the bound stops a cycle from running forever (#105).
      WHERE c.deleted_at IS NULL AND t.level <= ${MAX_CATEGORY_DEPTH}
    ),
    visible AS (
      SELECT p.id, p.category_id, min(v.measure) AS measure, min(v.currency) AS currency,
        min(${price}) AS any_price, min(${price}) FILTER (WHERE ${inStock}) AS stock_price
      FROM products p
      JOIN product_variants v ON v.product_id = p.id AND v.deleted_at IS NULL
      LEFT JOIN (${available}) stock ON stock.variant_id = v.id
      WHERE p.status = 'active' AND p.deleted_at IS NULL
        ${ids === undefined ? sql`` : sql`AND p.category_id IN (SELECT id FROM tree)`}
      GROUP BY p.id
    ),
    totals AS (
      SELECT t.root_id, count(*) AS product_count, count(DISTINCT v.measure) AS measures,
        min(v.measure) AS measure, coalesce(min(v.stock_price), min(v.any_price)) AS price_amount,
        min(v.currency) AS currency
      FROM tree t JOIN visible v ON v.category_id = t.id
      GROUP BY t.root_id
    ),
    -- The newest product with an image (ids are UUIDv7), for a category without its own.
    newest AS (
      SELECT DISTINCT ON (t.root_id) t.root_id, v.id AS product_id
      FROM tree t JOIN visible v ON v.category_id = t.id
      WHERE EXISTS (SELECT 1 FROM product_images i WHERE i.product_id = v.id)
      ORDER BY t.root_id, v.id DESC
    )
    SELECT c.id, c.parent_id, c.slug, c.name, c.sort_order,
      coalesce(c.image_key, photo.s3_key) AS image_key,
      totals.product_count, totals.measures, totals.measure, totals.price_amount, totals.currency
    FROM categories c
    LEFT JOIN totals ON totals.root_id = c.id
    LEFT JOIN newest ON newest.root_id = c.id
    LEFT JOIN LATERAL (
      SELECT i.s3_key FROM product_images i WHERE i.product_id = newest.product_id
      ORDER BY i.sort_order, i.id LIMIT 1
    ) photo ON true
    WHERE c.deleted_at IS NULL ${only}
    ORDER BY c.sort_order, c.id
  `;
}
