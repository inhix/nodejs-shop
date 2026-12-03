import { Inject, Injectable } from '@nestjs/common';
import type {
  Category,
  Locale,
  LocalizedText,
  ProductDetail,
  StoreCategoryList,
  StoreProductList,
  StoreProductListQuery,
  StoreProductSort,
} from '@shop/contracts';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { z } from 'zod';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { decodeCursor, encodeCursor } from '../http/cursor.js';
import { ValidationProblemException } from '../http/validation.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { categories, products, productVariants } from './catalog.schema.js';
import { notFound } from './editing.js';

/** The requested language, falling back to Ukrainian (always present). */
export function resolveText(text: LocalizedText, locale: Locale): string {
  return text[locale] ?? text.uk;
}

/** The last card of a page: which sort it belongs to, and that sort's keys. */
const cursorSchema = z.strictObject({
  sort: z.enum(['newest', 'price_asc', 'price_desc']),
  id: z.uuid(),
  price: z.int().min(0).optional(),
});

type Cursor = z.infer<typeof cursorSchema>;

const cardRowSchema = z.object({
  id: z.uuid(),
  slug: z.string(),
  name: z.object({ uk: z.string(), en: z.string().optional() }),
  category_id: z.uuid(),
  price_amount: z.coerce.number().int(),
  currency: z.string(),
  in_stock: z.boolean(),
});

function invalidCursor(): ValidationProblemException {
  return new ValidationProblemException([
    { in: 'query', pointer: '/cursor', code: 'invalid_cursor', detail: 'Invalid cursor' },
  ]);
}

/** ORDER BY and the keyset condition "after this cursor" for each sort. */
function ordering(sort: StoreProductSort, after: Cursor | undefined): { order: SQL; after?: SQL } {
  switch (sort) {
    case 'newest':
      return {
        order: sql`cards.id DESC`,
        ...(after && { after: sql`cards.id < ${after.id}` }),
      };
    case 'price_asc':
      return {
        order: sql`cards.price_amount ASC, cards.id ASC`,
        ...(after && {
          after: sql`(cards.price_amount, cards.id) > (${after.price}, ${after.id})`,
        }),
      };
    case 'price_desc':
      return {
        order: sql`cards.price_amount DESC, cards.id DESC`,
        ...(after && {
          after: sql`(cards.price_amount, cards.id) < (${after.price}, ${after.id})`,
        }),
      };
  }
}

/**
 * The storefront's read API (#80). Customers see only active products that are not deleted,
 * in categories that are not deleted; never stock counts, only whether a variant is in stock.
 */
@Injectable()
export class StoreCatalogService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(InventoryService) private readonly inventory: InventoryService,
  ) {}

  async categories(locale: Locale): Promise<StoreCategoryList> {
    const rows = await this.db
      .select({
        id: categories.id,
        parentId: categories.parentId,
        slug: categories.slug,
        name: categories.name,
        sortOrder: categories.sortOrder,
      })
      .from(categories)
      .where(isNull(categories.deletedAt))
      .orderBy(asc(categories.sortOrder), asc(categories.id));
    return { items: rows.map((row) => ({ ...row, name: resolveText(row.name, locale) })) };
  }

  async products(query: StoreProductListQuery): Promise<StoreProductList> {
    const after = query.cursor === undefined ? undefined : decodeCursor(query.cursor, cursorSchema);
    if (
      after !== undefined &&
      (after.sort !== query.sort || (after.sort !== 'newest') !== (after.price !== undefined))
    ) {
      throw invalidCursor();
    }

    // A category's list includes every category below it (#80, decision 3).
    let scope: SQL | undefined;
    if (query.category !== undefined) {
      const [category] = await this.db
        .select({ id: categories.id })
        .from(categories)
        .where(and(eq(categories.slug, query.category), isNull(categories.deletedAt)));
      if (category === undefined) throw notFound('category');
      scope = sql`p.category_id IN (
        WITH RECURSIVE scope AS (
          SELECT c.id FROM categories c WHERE c.id = ${category.id}
          UNION ALL
          SELECT c.id FROM categories c JOIN scope s ON c.parent_id = s.id
          WHERE c.deleted_at IS NULL
        )
        SELECT scope.id FROM scope
      )`;
    }

    const { order, after: afterCursor } = ordering(query.sort, after);
    const filters = [
      query.minPrice === undefined ? undefined : sql`cards.price_amount >= ${query.minPrice}`,
      query.maxPrice === undefined ? undefined : sql`cards.price_amount <= ${query.maxPrice}`,
      query.inStock === true ? sql`cards.in_stock` : undefined,
      afterCursor,
    ].filter((filter): filter is SQL => filter !== undefined);

    // Every outer column is written with its alias ("p.id"): inside a subquery, a bare "id"
    // would mean the subquery's own table (the bug found in #78).
    const result = await this.db.execute(sql`
      WITH cards AS (
        SELECT p.id, p.slug, p.name, p.category_id,
          cheapest.price_amount, cheapest.currency,
          EXISTS (
            SELECT 1 FROM product_variants v
            WHERE v.product_id = p.id AND v.deleted_at IS NULL
              AND v.id IN (${this.inventory.availableVariantIds()})
          ) AS in_stock
        FROM products p
        JOIN categories c ON c.id = p.category_id AND c.deleted_at IS NULL
        JOIN LATERAL (
          SELECT v.price_amount, v.currency FROM product_variants v
          WHERE v.product_id = p.id AND v.deleted_at IS NULL
          ORDER BY v.price_amount, v.id
          LIMIT 1
        ) cheapest ON true
        WHERE p.status = 'active' AND p.deleted_at IS NULL
          ${scope === undefined ? sql`` : sql`AND ${scope}`}
      )
      SELECT * FROM cards
      ${filters.length === 0 ? sql`` : sql`WHERE ${sql.join(filters, sql` AND `)}`}
      ORDER BY ${order}
      LIMIT ${query.limit + 1}
    `);

    const rows = z.array(cardRowSchema).parse(result.rows);
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    const nextCursor =
      rows.length > query.limit && last !== undefined
        ? encodeCursor({
            sort: query.sort,
            id: last.id,
            ...(query.sort !== 'newest' && { price: last.price_amount }),
          })
        : null;
    return {
      items: page.map((row) => ({
        id: row.id,
        slug: row.slug,
        name: resolveText(row.name, query.locale),
        categoryId: row.category_id,
        priceFrom: { amount: row.price_amount, currency: row.currency },
        // Images arrive with 2j.
        image: null,
        inStock: row.in_stock,
      })),
      nextCursor,
    };
  }

  async product(slug: string, locale: Locale): Promise<ProductDetail> {
    const [row] = await this.db
      .select({
        id: products.id,
        slug: products.slug,
        name: products.name,
        description: products.description,
        category: {
          id: categories.id,
          parentId: categories.parentId,
          slug: categories.slug,
          name: categories.name,
          sortOrder: categories.sortOrder,
        },
      })
      .from(products)
      .innerJoin(categories, eq(categories.id, products.categoryId))
      .where(
        and(
          eq(products.slug, slug),
          eq(products.status, 'active'),
          isNull(products.deletedAt),
          isNull(categories.deletedAt),
        ),
      );
    if (row === undefined) throw notFound('product');

    const variants = await this.db
      .select({
        id: productVariants.id,
        sku: productVariants.sku,
        priceAmount: productVariants.priceAmount,
        currency: productVariants.currency,
        attributes: productVariants.attributes,
      })
      .from(productVariants)
      .where(and(eq(productVariants.productId, row.id), isNull(productVariants.deletedAt)))
      .orderBy(asc(productVariants.createdAt), asc(productVariants.id));
    const stock = await this.inventory.stockFor(variants.map((variant) => variant.id));

    const category: Category = { ...row.category, name: resolveText(row.category.name, locale) };
    return {
      id: row.id,
      slug: row.slug,
      name: resolveText(row.name, locale),
      description: row.description === null ? null : resolveText(row.description, locale),
      category,
      variants: variants.map((variant) => ({
        id: variant.id,
        sku: variant.sku,
        price: { amount: variant.priceAmount, currency: variant.currency },
        attributes: variant.attributes,
        inStock: (stock.get(variant.id)?.available ?? 0) > 0,
      })),
      // Images arrive with 2j.
      images: [],
    };
  }
}
