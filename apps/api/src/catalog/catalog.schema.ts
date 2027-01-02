import {
  COLOR_FAMILIES,
  FIBRE_GROUPS,
  LOCALES,
  MAX_COLOR_FAMILIES,
  MEASURES,
  PATTERNS,
  PRODUCT_STATUSES,
} from '@shop/contracts';
import type {
  ColorFamily,
  CompositionPart,
  FibreGroup,
  Measure,
  Locale,
  LocalizedText,
  Pattern,
  VariantAttributes,
} from '@shop/contracts';
import { sql } from 'drizzle-orm';
import {
  check,
  customType,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  uuid,
  timestamp,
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
  emailCheck,
  id,
  localizedText,
  localizedTextCheck,
  moneyAmount,
  nonNegative,
  oneOf,
  positive,
  softDelete,
  sqlList,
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
    /** Shown under its products (#630). */
    description: localizedText(),
    /** For search engines; NULL: the page uses its name and description. */
    seoTitle: localizedText(),
    seoDescription: localizedText(),
    sortOrder: integer().notNull().default(0),
    /** The staff's image for it, in object storage (#392); shown beside its name, so no alt text. */
    imageKey: text().unique('categories_image_key_unique'),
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
    localizedTextCheck('categories_description_localized', table.description),
    localizedTextCheck('categories_seo_title_localized', table.seoTitle),
    localizedTextCheck('categories_seo_description_localized', table.seoDescription),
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
    /** For search engines (#630); NULL: the page uses its name and description. */
    seoTitle: localizedText(),
    seoDescription: localizedText(),
    status: text({ enum: PRODUCT_STATUSES }).notNull().default('draft'),
    /** Fabric only: what a 10×10 cm sample costs, in kopiykas (ADR 0034). NULL: no samples. */
    samplePriceAmount: integer(),
    version: version(),
    /**
     * Search (#82), kept up to date by Postgres. Words of the name (weight A), the slug, which
     * is the Latin transliteration (B), and the description (C), unaccented, `simple` config.
     */
    searchVector: tsvector().generatedAlwaysAs(
      sql`setweight(to_tsvector('simple', shop_unaccent(coalesce(name ->> 'uk', '') || ' ' || coalesce(name ->> 'en', '') || ' ' || coalesce(name ->> 'ru', ''))), 'A') || setweight(to_tsvector('simple', replace(slug, '-', ' ')), 'B') || setweight(to_tsvector('simple', shop_unaccent(coalesce(description ->> 'uk', '') || ' ' || coalesce(description ->> 'en', '') || ' ' || coalesce(description ->> 'ru', ''))), 'C')`,
    ),
    /** The name in every language and the slug's words, lower-cased, for typo matching. */
    searchName: text().generatedAlwaysAs(
      sql`lower(shop_unaccent(coalesce(name ->> 'uk', '') || ' ' || coalesce(name ->> 'en', '') || ' ' || coalesce(name ->> 'ru', '') || ' ' || replace(slug, '-', ' ')))`,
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
    positive('products_sample_price_amount_positive', table.samplePriceAmount),
    localizedTextCheck('products_name_localized', table.name),
    localizedTextCheck('products_description_localized', table.description),
    localizedTextCheck('products_seo_title_localized', table.seoTitle),
    localizedTextCheck('products_seo_description_localized', table.seoDescription),
  ],
);

/**
 * Addresses a category had before (#626): the storefront sends their visitors to the current one.
 * A slug is never here and in `categories` at once: whoever takes it takes it over (old-slugs.ts).
 */
export const categoryOldSlugs = pgTable(
  'category_old_slugs',
  {
    slug: text().primaryKey(),
    categoryId: uuid()
      .notNull()
      .references(() => categories.id, { onDelete: 'restrict' }),
    ...timestamps(),
  },
  (table) => [index('category_old_slugs_category_id_idx').on(table.categoryId)],
);

/** The same for products. */
export const productOldSlugs = pgTable(
  'product_old_slugs',
  {
    slug: text().primaryKey(),
    productId: uuid()
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    ...timestamps(),
  },
  (table) => [index('product_old_slugs_product_id_idx').on(table.productId)],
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
    // A sale (#752, ADR 0056): the price during it, for one quantity like the normal price, and
    // its first and last day in Kyiv. All three or none; an ended one stays until staff change it.
    salePriceAmount: integer(),
    saleStartsOn: date(),
    saleEndsOn: date(),
    attributes: jsonb().$type<VariantAttributes>().notNull().default({}),
    // ADR 0032: `piece` (every variant before fabric) or `length`, counted in 10 cm steps. The
    // price is for one quantity, so a fabric's is per 10 cm; minimum and step use the same
    // quantities. A product's variants share one measure (checked by the admin service).
    measure: text().$type<Measure>().notNull().default('piece'),
    minQuantity: integer().notNull().default(1),
    quantityStep: integer().notNull().default(1),
    // ADR 0033: one or two colour families for the filter (a print's ground and pattern), and
    // the shade of the variant's colour square. Its colour's name stays in `attributes`.
    colorFamilies: text()
      .array()
      .$type<ColorFamily[]>()
      .notNull()
      .default(sql`'{}'::text[]`),
    swatchHex: text(),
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
    check(
      'product_variants_sale_complete',
      sql`num_nonnulls(${table.salePriceAmount}, ${table.saleStartsOn}, ${table.saleEndsOn}) IN (0, 3)`,
    ),
    check(
      'product_variants_sale_price_lower',
      sql`${table.salePriceAmount} > 0 AND ${table.salePriceAmount} < ${table.priceAmount}`,
    ),
    check('product_variants_sale_days_in_order', sql`${table.saleStartsOn} <= ${table.saleEndsOn}`),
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
    check(
      'product_variants_color_families_known',
      sql`${table.colorFamilies} <@ ARRAY[${sqlList(COLOR_FAMILIES)}]::text[] AND cardinality(${table.colorFamilies}) <= ${sql.raw(String(MAX_COLOR_FAMILIES))}`,
    ),
    check('product_variants_swatch_hex_format', sql`${table.swatchHex} ~ '^#[0-9a-f]{6}$'`),
  ],
);

/**
 * A product's details (ADR 0033): what the catalog filters by and the product page lists. One
 * row per product, only while it has any; written with the product and under its version.
 * `fibre_group` is derived from the composition by the catalog service (the main fibre from
 * 80%, otherwise `mixed`), so the filter needs no JSON work. Width and density are for fabric.
 */
export const productDetails = pgTable(
  'product_details',
  {
    productId: uuid()
      .primaryKey()
      .references(() => products.id, { onDelete: 'restrict' }),
    /** `[{ "fibre": "cotton", "percent": 95 }, ...]`, largest share first; `[]` when not given. */
    composition: jsonb().$type<CompositionPart[]>().notNull().default([]),
    fibreGroup: text().$type<FibreGroup>(),
    widthCm: integer(),
    densityGsm: integer(),
    pattern: text().$type<Pattern>(),
    care: localizedText(),
    /** Extra rows (#385): `[{ "label": { "uk": … }, "value": { "uk": … } }, ...]`; `[]` when none. */
    extra: jsonb().$type<{ label: LocalizedText; value: LocalizedText }[]>().notNull().default([]),
    ...timestamps(),
  },
  (table) => [
    check('product_details_composition_array', sql`jsonb_typeof(${table.composition}) = 'array'`),
    check('product_details_extra_array', sql`jsonb_typeof(${table.extra}) = 'array'`),
    oneOf('product_details_fibre_group_valid', table.fibreGroup, FIBRE_GROUPS),
    // The group is there exactly when the composition is.
    check(
      'product_details_fibre_group_with_composition',
      sql`(${table.fibreGroup} IS NULL) = (jsonb_array_length(${table.composition}) = 0)`,
    ),
    check('product_details_width_cm_range', sql`${table.widthCm} BETWEEN 30 AND 400`),
    check('product_details_density_gsm_range', sql`${table.densityGsm} BETWEEN 20 AND 1000`),
    oneOf('product_details_pattern_valid', table.pattern, PATTERNS),
    localizedTextCheck('product_details_care_localized', table.care),
  ],
);

/**
 * Templates for product details (#719): names of extra rows, without values, that start a form. No
 * product refers to one, so they are deleted for good. One name in any case of its letters.
 */
export const detailsTemplates = pgTable(
  'details_templates',
  {
    id: id(),
    name: text().notNull(),
    /** `[{ "uk": "Плетіння", "en": "Weave" }, ...]`, in their order. */
    fields: jsonb().$type<LocalizedText[]>().notNull(),
    version: version(),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('details_templates_name_unique').on(sql`lower(${table.name})`),
    check('details_templates_fields_array', sql`jsonb_typeof(${table.fields}) = 'array'`),
    positive('details_templates_version_positive', table.version),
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

/**
 * The smaller copies of a photo (ADR 0027, #648), one row per original once they are made. By the
 * file's key, which never gets other content, and without a foreign key: the original belongs to a
 * product image or a category. No widths: the original cannot be read and is shown as it is.
 */
export const photoSizes = pgTable(
  'photo_sizes',
  {
    id: id(),
    originalKey: text().notNull().unique('photo_sizes_original_key_unique'),
    /** The copies' shorter sides in pixels, smallest first; none when they could not be made. */
    widths: integer().array().notNull(),
    /** Set while the copies are being made. One left behind means the worker stopped on it (#686). */
    startedAt: timestamp({ withTimezone: true }),
    /** Which set of sizes was made; under `PHOTO_SIZES_VERSION` they are made again (#715). */
    version: integer().notNull().default(1),
    ...timestamps(),
  },
  (table) => [check('photo_sizes_widths_positive', sql`0 < ALL(${table.widths})`)],
);

/**
 * How many times a text was searched on a day (ADR 0035). No customer, address or time of day,
 * on purpose: so also no `id` (a UUIDv7 holds the time) and no `timestamps()`. Deleted after 90
 * days.
 */
export const searchCounts = pgTable(
  'search_counts',
  {
    /** UTC. */
    day: date().notNull(),
    locale: text({ enum: LOCALES }).notNull(),
    query: text().notNull(),
    searches: integer().notNull(),
  },
  (table) => [
    // Day first: serves the last 30 days, the clean-up and the counting itself.
    primaryKey({ columns: [table.day, table.locale, table.query] }),
    oneOf('search_counts_locale_valid', table.locale, LOCALES),
    positive('search_counts_searches_positive', table.searches),
  ],
);

/**
 * How many different customers bought each fabric in the last 90 days (ADR 0036): a number, never
 * who. Rewritten every hour by `PopularFabricsJob`; a fabric nobody bought has no row.
 */
export const productPopularity = pgTable(
  'product_popularity',
  {
    productId: uuid()
      .primaryKey()
      .references(() => products.id, { onDelete: 'restrict' }),
    buyers: integer().notNull(),
    ...timestamps(),
  },
  (table) => [positive('product_popularity_buyers_positive', table.buyers)],
);

/**
 * The stars of a product (ADR 0059): how many reviews customers see, and the sum of their stars.
 * Written by `ProductRatings` only; a product nobody reviewed has no row.
 */
export const productRatings = pgTable(
  'product_ratings',
  {
    productId: uuid()
      .primaryKey()
      .references(() => products.id, { onDelete: 'restrict' }),
    count: integer().notNull(),
    sum: integer().notNull(),
    ...timestamps(),
  },
  (table) => [
    nonNegative('product_ratings_count_non_negative', table.count),
    check(
      'product_ratings_sum_fits_count',
      sql`${table.sum} BETWEEN ${table.count} AND ${table.count} * 5`,
    ),
  ],
);

/** Searches staff keep from customers, in every language (#395, decision 9). */
export const hiddenSearches = pgTable('hidden_searches', {
  id: id(),
  query: text().notNull().unique('hidden_searches_query_unique'),
  ...timestamps(),
});

/**
 * Who wants an email when a sold-out variant is back (#751, ADR 0055). Deleted once it is sent,
 * and after six months at the latest.
 */
export const backInStockRequests = pgTable(
  'back_in_stock_requests',
  {
    id: id(),
    variantId: uuid()
      .notNull()
      .references(() => productVariants.id, { onDelete: 'cascade' }),
    email: text().notNull(),
    locale: text().$type<Locale>().notNull(),
    /** Since when the variant is available again, as the job saw it; `null` while it is not. */
    backSince: timestamp({ withTimezone: true }),
    /** When the email was handed to the queue. */
    notifiedAt: timestamp({ withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    // Also the foreign key's index.
    unique('back_in_stock_requests_variant_id_email_unique').on(table.variantId, table.email),
    index('back_in_stock_requests_email_idx').on(table.email),
    emailCheck('back_in_stock_requests_email_normalised', table.email),
    oneOf('back_in_stock_requests_locale_valid', table.locale, LOCALES),
  ],
);
