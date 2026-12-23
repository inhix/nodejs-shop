import { MEASURES, PRODUCT_STATUSES } from '@shop/contracts';
import type { Measure, VariantAttributes } from '@shop/contracts';
import { sql } from 'drizzle-orm';
import {
  check,
  customType,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

/** Postgres's `tsvector`, which Drizzle has no built-in column type for. */
const tsvector = customType<{ data: string }>({
  dataType() {
    return 'tsvector';
  },
});

import {
  currency,
  id,
  localizedText,
  localizedTextCheck,
  moneyAmount,
  nonNegative,
  oneOf,
  positive,
  softDelete,
  timestamps,
  version,
} from '../database/columns.js';

/**
 * Catalog tables (docs/architecture.md, "Users and catalog"). Owned by the catalog module;
 * other modules read the catalog through its service, never these tables.
 *
 * Rows are soft-deleted (`deleted_at`) because orders and carts refer to them, so slugs and
 * SKUs stay unique among deleted rows too: an old order's SKU never points to another product.
 * Images are hard-deleted; nothing else refers to them.
 */

/** Same rule as `slugSchema` in @shop/contracts. */
const SLUG_PATTERN = '^[a-z0-9]+(-[a-z0-9]+)*$';

export const categories = pgTable(
  'categories',
  {
    id: id(),
    parentId: uuid().references((): AnyPgColumn => categories.id, { onDelete: 'restrict' }),
    slug: text().notNull().unique('categories_slug_unique'),
    name: localizedText().notNull(),
    sortOrder: integer().notNull().default(0),
    version: version(),
    ...timestamps(),
    ...softDelete(),
  },
  (table) => [
    index('categories_parent_id_idx').on(table.parentId),
    check('categories_slug_format', sql`${table.slug} ~ ${sql.raw(`'${SLUG_PATTERN}'`)}`),
    check('categories_not_own_parent', sql`${table.parentId} <> ${table.id}`),
    positive('categories_version_positive', table.version),
    localizedTextCheck('categories_name_localized', table.name),
  ],
);

export const products = pgTable(
  'products',
  {
    id: id(),
    categoryId: uuid()
      .notNull()
      .references(() => categories.id, { onDelete: 'restrict' }),
    slug: text().notNull().unique('products_slug_unique'),
    name: localizedText().notNull(),
    description: localizedText(),
    status: text({ enum: PRODUCT_STATUSES }).notNull().default('draft'),
    version: version(),
    /**
     * Search (#82), kept up to date by Postgres. Words of the name (weight A), the slug, which
     * is the Latin transliteration (B), and the description (C), unaccented, `simple` config.
     */
    searchVector: tsvector().generatedAlwaysAs(
      sql`setweight(to_tsvector('simple', shop_unaccent(coalesce(name ->> 'uk', '') || ' ' || coalesce(name ->> 'en', ''))), 'A') || setweight(to_tsvector('simple', replace(slug, '-', ' ')), 'B') || setweight(to_tsvector('simple', shop_unaccent(coalesce(description ->> 'uk', '') || ' ' || coalesce(description ->> 'en', ''))), 'C')`,
    ),
    /** The name in both languages and the slug's words, lower-cased, for typo matching. */
    searchName: text().generatedAlwaysAs(
      sql`lower(shop_unaccent(coalesce(name ->> 'uk', '') || ' ' || coalesce(name ->> 'en', '') || ' ' || replace(slug, '-', ' ')))`,
    ),
    ...timestamps(),
    ...softDelete(),
  },
  (table) => [
    index('products_category_id_idx').on(table.categoryId),
    index('products_search_vector_idx').using('gin', table.searchVector),
    index('products_search_name_trgm_idx').using('gin', table.searchName.op('gin_trgm_ops')),
    // Storefront listing: a category's visible products, newest first. Listings sort by id
    // (UUIDv7, so creation order), which is what the index must hold (#111).
    index('products_listing_idx')
      // NULLS FIRST is what `ORDER BY id DESC` means; with NULLS LAST Postgres sorts anyway.
      .on(table.categoryId, table.id.desc().nullsFirst())
      .where(sql`${table.status} = 'active' AND ${table.deletedAt} IS NULL`),
    // The image sweep's "deleted over 30 days ago" (#183 I11). Partial: few products are deleted.
    index('products_deleted_at_idx')
      .on(table.deletedAt)
      .where(sql`${table.deletedAt} IS NOT NULL`),
    check('products_slug_format', sql`${table.slug} ~ ${sql.raw(`'${SLUG_PATTERN}'`)}`),
    oneOf('products_status_valid', table.status, PRODUCT_STATUSES),
    positive('products_version_positive', table.version),
    localizedTextCheck('products_name_localized', table.name),
    localizedTextCheck('products_description_localized', table.description),
  ],
);

export const productVariants = pgTable(
  'product_variants',
  {
    id: id(),
    productId: uuid()
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    sku: text().notNull().unique('product_variants_sku_unique'),
    priceAmount: moneyAmount(),
    currency: currency(),
    attributes: jsonb().$type<VariantAttributes>().notNull().default({}),
    // ADR 0032: `piece` (every variant before fabric) or `length`, counted in 10 cm steps. The
    // price is for one quantity, so a fabric's is per 10 cm; minimum and step use the same
    // quantities. A product's variants share one measure (checked by the admin service).
    measure: text().$type<Measure>().notNull().default('piece'),
    minQuantity: integer().notNull().default(1),
    quantityStep: integer().notNull().default(1),
    version: version(),
    ...timestamps(),
    ...softDelete(),
  },
  (table) => [
    index('product_variants_product_id_idx').on(table.productId),
    // Storefront search by SKU prefix (`lower(sku) LIKE 'abc%'`), live variants only (#107).
    index('product_variants_sku_prefix_idx')
      .using('btree', sql`lower(${table.sku}) text_pattern_ops`)
      .where(sql`${table.deletedAt} IS NULL`),
    // Target of product_images' two-column foreign key (an image's variant is of its product).
    unique('product_variants_id_product_id_unique').on(table.id, table.productId),
    check('product_variants_sku_format', sql`${table.sku} ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'`),
    nonNegative('product_variants_price_amount_non_negative', table.priceAmount),
    check('product_variants_attributes_object', sql`jsonb_typeof(${table.attributes}) = 'object'`),
    positive('product_variants_version_positive', table.version),
    // Prices are compared and sorted across variants: one currency, until there are more
    // (#111). The contract allows only UAH too.
    check('product_variants_currency_uah', sql`${table.currency} = 'UAH'`),
    oneOf('product_variants_measure_known', table.measure, MEASURES),
    positive('product_variants_min_quantity_positive', table.minQuantity),
    positive('product_variants_quantity_step_positive', table.quantityStep),
    // Pieces are counted one by one; fabric's minimum and step fit within a 100 m line.
    check(
      'product_variants_quantities_fit_measure',
      sql`CASE ${table.measure}
        WHEN 'piece' THEN ${table.minQuantity} = 1 AND ${table.quantityStep} = 1
        ELSE ${table.minQuantity} <= 1000 AND ${table.quantityStep} <= 1000
      END`,
    ),
  ],
);

export const productImages = pgTable(
  'product_images',
  {
    id: id(),
    productId: uuid()
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    /** Set when the image shows one variant (for example one colour). */
    variantId: uuid(),
    s3Key: text().notNull().unique('product_images_s3_key_unique'),
    alt: localizedText(),
    sortOrder: integer().notNull().default(0),
    version: version(),
    ...timestamps(),
  },
  (table) => [
    index('product_images_product_id_sort_order_idx').on(table.productId, table.sortOrder),
    index('product_images_variant_id_product_id_idx').on(table.variantId, table.productId),
    // A NULL variant_id skips the check (MATCH SIMPLE): product-wide images need no variant.
    foreignKey({
      name: 'product_images_variant_of_product_fk',
      columns: [table.variantId, table.productId],
      foreignColumns: [productVariants.id, productVariants.productId],
    }).onDelete('restrict'),
    localizedTextCheck('product_images_alt_localized', table.alt),
    nonNegative('product_images_sort_order_non_negative', table.sortOrder),
    positive('product_images_version_positive', table.version),
  ],
);
