import { Inject, Injectable } from '@nestjs/common';
import { MAX_CATEGORY_DEPTH } from '@shop/contracts';
import {
  MAX_KOPIYKAS,
  measureSchema,
  pricePerMetre,
  STEPS_PER_METRE,
  STORE_PRODUCT_SORTS,
} from '@shop/contracts';
import type {
  Category,
  Locale,
  LocalizedText,
  ProductDetail,
  ProductImage,
  StoreCategoryList,
  StoreProductList,
  StoreProductListQuery,
  StoreProductSort,
} from '@shop/contracts';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { z } from 'zod';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { decodeCursor, encodeCursor } from '../http/cursor.js';
import { ValidationProblemException } from '../http/validation.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { OBJECT_STORAGE } from '../platform/storage/object-storage.js';
import type { ObjectStorage } from '../platform/storage/object-storage.js';
import { categories, productImages, products, productVariants } from './catalog.schema.js';
import { notFound } from './editing.js';
import { imagesOf } from './images.js';
import { adminDetailsOf, toStoreDetails } from './product-details.js';

/** The requested language, falling back to Ukrainian (always present). */
export function resolveText(text: LocalizedText, locale: Locale): string {
  return text[locale] ?? text.uk;
}

/** The last card of a page: which sort it belongs to, and that sort's keys. */
const cursorSchema = z.strictObject({
  // The contract's list: a sort added there must page too (#128).
  sort: z.enum(STORE_PRODUCT_SORTS),
  id: z.uuid(),
  // Bounded like the price filters: a larger number would reach Postgres and fail (#102).
  price: z.int().min(0).max(MAX_KOPIYKAS).optional(),
  /** The search score as an exact decimal string, so paging never drifts on floats. */
  rank: z
    .string()
    .max(32)
    .regex(/^\d+(\.\d+)?$/)
    .optional(),
});

type Cursor = z.infer<typeof cursorSchema>;

const cardRowSchema = z.object({
  id: z.uuid(),
  slug: z.string(),
  name: z.object({ uk: z.string(), en: z.string().optional() }),
  category_id: z.uuid(),
  price_amount: z.coerce.number().int(),
  currency: z.string(),
  measure: measureSchema,
  in_stock: z.boolean(),
  rank: z.string().nullable(),
});

/** SKU matches outrank any text match (#82). */
const SKU_MATCH_BOOST = 10;

/** Below this many letters and digits, typos are not tolerated: «ак» would match too much. */
const MIN_FUZZY_LENGTH = 3;

/** `%`, `_` and `\\` in a query are literal characters, not wildcards. */
function escapeLike(text: string): string {
  return text.replaceAll(/[\\%_]/g, (character) => `\\${character}`);
}

/**
 * The search parts of the query for `q` (#82). Postgres has no Ukrainian configuration, so
 * words are matched by their start (`сукн` finds «сукня» and «сукні»), typos by trigram word
 * similarity at pg_trgm's default threshold (0.6), and SKUs by their start.
 *
 * The query's words come from Postgres's own parser, like the stored text (so `1.5` stays one
 * word), each unaccented, quoted and matched as a prefix: no character in `q` can become
 * `tsquery` syntax (#107). Candidates come from three lookups combined with UNION, each served
 * by its own index (text: GIN on `search_vector`; typos: trigram GIN on `search_name`; SKUs:
 * `lower(sku)` prefix); an OR across them made Postgres read every product (#107). Exported
 * for the plan test.
 */
export function searchTerms(q: string): { match: SQL; rank: SQL } {
  const fuzzy = (q.match(/[\p{L}\p{N}]/gu) ?? []).length >= MIN_FUZZY_LENGTH;
  // Lexemes are quoted for to_tsquery (quotes doubled, backslashes dropped): the parser keeps
  // `:` inside URLs and paths (`shop.ua/x:1`), which unquoted would be tsquery syntax.
  const query = sql`(
    SELECT to_tsquery('simple', string_agg(
      '''' || replace(replace(lexeme, '\\', ''), '''', '''''') || ''':*', ' & '))
    FROM unnest(to_tsvector('simple', shop_unaccent(${q})))
  )`;
  const normalized = sql`lower(shop_unaccent(${q}))`;
  const skuPrefix = `${escapeLike(q.trim().toLowerCase())}%`;
  const candidates = sql`(
    SELECT id FROM products WHERE search_vector @@ ${query}
    ${fuzzy ? sql`UNION SELECT id FROM products WHERE ${normalized} <% search_name` : sql``}
    UNION
    SELECT product_id FROM product_variants
    WHERE deleted_at IS NULL AND lower(sku) LIKE ${skuPrefix}
  )`;
  const skuMatch = sql`EXISTS (
    SELECT 1 FROM product_variants v
    WHERE v.product_id = p.id AND v.deleted_at IS NULL AND lower(v.sku) LIKE ${skuPrefix}
  )`;
  const textScore = sql`coalesce(ts_rank(p.search_vector, ${query}), 0)`;
  const fuzzyScore = fuzzy ? sql`word_similarity(${normalized}, p.search_name)` : sql`0`;
  return {
    match: sql`p.id IN ${candidates}`,
    rank: sql`round(((CASE WHEN ${skuMatch} THEN ${SKU_MATCH_BOOST} ELSE 0 END) + ${textScore} + ${fuzzyScore})::numeric, 6)`,
  };
}

function invalidCursor(): ValidationProblemException {
  return new ValidationProblemException([
    { in: 'query', pointer: '/cursor', code: 'invalid_cursor', detail: 'Invalid cursor' },
  ]);
}

/** A cursor belongs to one sort and carries exactly that sort's keys. */
function cursorFits(cursor: Cursor, sort: StoreProductSort): boolean {
  const pricedSort = sort === 'price_asc' || sort === 'price_desc';
  return (
    cursor.sort === sort &&
    pricedSort === (cursor.price !== undefined) &&
    (sort === 'relevance') === (cursor.rank !== undefined)
  );
}

/** ORDER BY and the keyset condition "after this cursor" for each sort. */
function ordering(sort: StoreProductSort, after: Cursor | undefined): { order: SQL; after?: SQL } {
  switch (sort) {
    case 'relevance':
      return {
        order: sql`cards.rank DESC, cards.id DESC`,
        ...(after && {
          after: sql`(cards.rank, cards.id) < (${after.rank}::numeric, ${after.id})`,
        }),
      };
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
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  private toImage(
    image: { s3Key: string; alt: LocalizedText | null; variantId: string | null },
    locale: Locale,
  ): ProductImage {
    return {
      url: this.storage.publicUrl(image.s3Key),
      alt: image.alt === null ? null : resolveText(image.alt, locale),
      variantId: image.variantId,
    };
  }

  /** Each product's first image (the card picture), for one page of products. */
  private async firstImages(productIds: readonly string[]) {
    if (productIds.length === 0) return new Map<string, never>();
    const rows = await this.db
      .selectDistinctOn([productImages.productId], {
        productId: productImages.productId,
        s3Key: productImages.s3Key,
        alt: productImages.alt,
        variantId: productImages.variantId,
      })
      .from(productImages)
      .where(inArray(productImages.productId, [...productIds]))
      .orderBy(productImages.productId, asc(productImages.sortOrder), asc(productImages.id));
    return new Map(rows.map((row) => [row.productId, row]));
  }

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
    const sort: StoreProductSort = query.sort ?? (query.q === undefined ? 'newest' : 'relevance');
    if (sort === 'relevance' && query.q === undefined) {
      throw new ValidationProblemException([
        {
          in: 'query',
          pointer: '/sort',
          code: 'relevance_needs_q',
          detail: 'Sorting by relevance needs a search query (q).',
        },
      ]);
    }
    const after = query.cursor === undefined ? undefined : decodeCursor(query.cursor, cursorSchema);
    if (after !== undefined && !cursorFits(after, sort)) throw invalidCursor();
    const search = query.q === undefined ? undefined : searchTerms(query.q);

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
          SELECT c.id, 1 AS level FROM categories c WHERE c.id = ${category.id}
          UNION ALL
          SELECT c.id, s.level + 1 FROM categories c JOIN scope s ON c.parent_id = s.id
          -- A tree is never deeper; the bound stops a cycle from running forever (#105).
          WHERE c.deleted_at IS NULL AND s.level <= ${MAX_CATEGORY_DEPTH}
        )
        SELECT scope.id FROM scope
      )`;
    }

    const { order, after: afterCursor } = ordering(sort, after);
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
          ${search === undefined ? sql`NULL::numeric` : search.rank} AS rank,
          cheapest.price_amount, cheapest.currency, cheapest.measure,
          -- In stock: one quantity of a piece, one minimum cut of fabric (ADR 0032).
          EXISTS (
            SELECT 1 FROM product_variants v
            JOIN (${this.inventory.availableQuantities()}) stock ON stock.variant_id = v.id
            WHERE v.product_id = p.id AND v.deleted_at IS NULL
              AND stock.available >= v.min_quantity
          ) AS in_stock
        FROM products p
        JOIN categories c ON c.id = p.category_id AND c.deleted_at IS NULL
        -- The price customers read and filter by: per piece, or per metre for fabric, whose
        -- stored price is per 10 cm (ADR 0032). A product's variants share one measure.
        JOIN LATERAL (
          SELECT v.price_amount * CASE v.measure WHEN 'length' THEN ${STEPS_PER_METRE} ELSE 1 END
              AS price_amount,
            v.currency, v.measure
          FROM product_variants v
          WHERE v.product_id = p.id AND v.deleted_at IS NULL
          ORDER BY 1, v.id
          LIMIT 1
        ) cheapest ON true
        WHERE p.status = 'active' AND p.deleted_at IS NULL
          ${scope === undefined ? sql`` : sql`AND ${scope}`}
          ${search === undefined ? sql`` : sql`AND ${search.match}`}
      )
      SELECT * FROM cards
      ${filters.length === 0 ? sql`` : sql`WHERE ${sql.join(filters, sql` AND `)}`}
      ORDER BY ${order}
      LIMIT ${query.limit + 1}
    `);

    const rows = z.array(cardRowSchema).parse(result.rows);
    const page = rows.slice(0, query.limit);
    const images = await this.firstImages(page.map((row) => row.id));
    const last = page.at(-1);
    const nextCursor =
      rows.length > query.limit && last !== undefined
        ? encodeCursor({
            sort,
            id: last.id,
            ...((sort === 'price_asc' || sort === 'price_desc') && { price: last.price_amount }),
            ...(sort === 'relevance' && last.rank !== null && { rank: last.rank }),
          })
        : null;
    return {
      items: page.map((row) => {
        const image = images.get(row.id);
        return {
          id: row.id,
          slug: row.slug,
          name: resolveText(row.name, query.locale),
          categoryId: row.category_id,
          measure: row.measure,
          priceFrom: { amount: row.price_amount, currency: row.currency },
          image: image === undefined ? null : this.toImage(image, query.locale),
          inStock: row.in_stock,
        };
      }),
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
        measure: productVariants.measure,
        minQuantity: productVariants.minQuantity,
        quantityStep: productVariants.quantityStep,
        attributes: productVariants.attributes,
        colorFamilies: productVariants.colorFamilies,
        swatchHex: productVariants.swatchHex,
      })
      .from(productVariants)
      .where(and(eq(productVariants.productId, row.id), isNull(productVariants.deletedAt)))
      .orderBy(asc(productVariants.createdAt), asc(productVariants.id));
    const stock = await this.inventory.stockFor(variants.map((variant) => variant.id));
    const details = await adminDetailsOf(this.db, row.id);

    const category: Category = { ...row.category, name: resolveText(row.category.name, locale) };
    return {
      id: row.id,
      slug: row.slug,
      name: resolveText(row.name, locale),
      description: row.description === null ? null : resolveText(row.description, locale),
      category,
      details: details === null ? null : toStoreDetails(details, locale),
      variants: variants.map((variant) => ({
        id: variant.id,
        sku: variant.sku,
        price: { amount: variant.priceAmount, currency: variant.currency },
        measure: variant.measure,
        minQuantity: variant.minQuantity,
        quantityStep: variant.quantityStep,
        pricePerMetre:
          variant.measure === 'length'
            ? { amount: pricePerMetre(variant.priceAmount), currency: variant.currency }
            : null,
        attributes: variant.attributes,
        colorFamilies: variant.colorFamilies,
        swatchHex: variant.swatchHex,
        // One quantity of a piece, one minimum cut of fabric (ADR 0032).
        inStock: (stock.get(variant.id)?.available ?? 0) >= variant.minQuantity,
      })),
      images: (await imagesOf(this.db, row.id)).map((image) => this.toImage(image, locale)),
    };
  }
}
