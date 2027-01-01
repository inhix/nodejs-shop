import { Inject, Injectable } from '@nestjs/common';
import {
  DEFAULT_LOCALE,
  compositionPartSchema,
  DENSITY_RANGE_BOUNDS,
  DENSITY_RANGES,
  COLOR_FAMILIES,
  FIBRE_GROUPS,
  LOCALES,
  localizedTextSchema,
  MAX_KOPIYKAS,
  MAX_POPULAR_FABRICS,
  MAX_PRODUCT_ADDRESSES,
  MAX_SUGGESTED_CATEGORIES,
  MAX_SUGGESTED_PRODUCTS,
  MEASURES,
  measureSchema,
  storeSalesSchema,
  PATTERNS,
  WIDTH_RANGE_BOUNDS,
  WIDTH_RANGES,
  pricePerMetre,
  STEPS_PER_METRE,
  STORE_PRODUCT_SORTS,
} from '@shop/contracts';
import type {
  Category,
  CategoryDetail,
  Locale,
  LocalizedText,
  ProductDetail,
  ProductImage,
  ProductSummary,
  StoreCategory,
  StoreSales,
  Measure,
  StoreCategoryList,
  StorePopularFabrics,
  StoreProductAddresses,
  StoreProductFacets,
  StoreProductFacetsQuery,
  StoreProductList,
  StoreProductListQuery,
  StoreProductSort,
  StoreSuggestions,
  StoreSuggestionsQuery,
} from '@shop/contracts';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { z } from 'zod';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { decodeCursor, encodeCursor } from '../http/cursor.js';
import { ValidationProblemException } from '../http/validation.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { OBJECT_STORAGE } from '../platform/storage/object-storage.js';
import type { ObjectStorage } from '../platform/storage/object-storage.js';
import { categories, products, productVariants } from './catalog.schema.js';
import {
  categoryScope,
  categorySummaries,
  categorySummaryRowSchema,
} from './category-summaries.js';
import { notFound } from './editing.js';
import { firstImages, imagesOf } from './images.js';
import { imageFields, photoLinks } from './photo-sizes.js';
import type { PhotoLink } from './photo-sizes.js';
import { categoryHasOrHadSlug, productHasOrHadSlug } from './old-slugs.js';
import { adminDetailsOf, toStoreDetails } from './product-details.js';
import { CURRENT_PRICE, CURRENT_PRICE_OF_V, toProductSale, V_ON_SALE } from './sale-price.js';
import { samplePriceOf } from './sample-price.js';
import { matchingCategories, searchTerms } from './search.js';

/** The requested language, falling back to Ukrainian (always present). */
export function resolveText(text: LocalizedText, locale: Locale): string {
  return text[locale] ?? text.uk;
}

/** A description and the language it is in, for screen readers and search engines. */
function descriptionFields(description: LocalizedText | null, locale: Locale) {
  if (description === null) return { description: null, descriptionLanguage: null };
  return {
    description: resolveText(description, locale),
    descriptionLanguage: description[locale] === undefined ? DEFAULT_LOCALE : locale,
  };
}

/** The languages a product or a category has a name in: what its page is translated into. */
function languagesOf(name: LocalizedText): Locale[] {
  return LOCALES.filter((locale) => name[locale] !== undefined);
}

interface StoredImage {
  readonly s3Key: string;
  readonly alt: LocalizedText | null;
  readonly variantId: string | null;
}

/** A product's image as customers get it; `linkOf` comes from `photoLinks`. */
export function toStoreImage(
  image: StoredImage,
  linkOf: (key: string) => PhotoLink,
  locale: Locale,
): ProductImage {
  return {
    ...linkOf(image.s3Key),
    alt: image.alt === null ? null : resolveText(image.alt, locale),
    variantId: image.variantId,
  };
}

/**
 * What staff wrote for search engines, in this language only: an English page is better off with
 * its English name than with a Ukrainian title (#630).
 */
function searchFields(
  row: { seoTitle: LocalizedText | null; seoDescription: LocalizedText | null },
  locale: Locale,
) {
  return {
    seoTitle: row.seoTitle?.[locale] ?? null,
    seoDescription: row.seoDescription?.[locale] ?? null,
  };
}

/** ADR 0036: with fewer buyers a fabric is not called popular. */
export const MIN_FABRIC_BUYERS = 3;

/** The last card of a page: which sort it belongs to, and that sort's keys. */
const cursorSchema = z.strictObject({
  // The contract's list: a sort added there must page too (#128).
  sort: z.enum(STORE_PRODUCT_SORTS),
  id: z.uuid(),
  /** Whether the page ended among what is in stock (#779); not for `relevance`. */
  inStock: z.boolean().optional(),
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
  name: localizedTextSchema,
  category_id: z.uuid(),
  price_amount: z.coerce.number().int(),
  normal_price: z.coerce.number().int(),
  sale_ends_on: z.string().nullable(),
  currency: z.string(),
  measure: measureSchema,
  in_stock: z.boolean(),
  rank: z.string().nullable(),
  composition: z.array(compositionPartSchema),
  width_cm: z.int().nullable(),
  swatches: z.array(z.string()),
});

/** The filter groups that have counts (ADR 0033, decision 7). */
type FacetGroup = 'fibre' | 'color' | 'pattern' | 'width' | 'density';

const facetRowSchema = z.object({
  facet: z.enum(['fibre', 'color', 'pattern', 'width', 'density', 'measure', 'total']),
  value: z.string().nullable(),
  count: z.coerce.number().int(),
});

/** `CASE` naming the range a column falls in, from the contracts' bounds. */
function rangeOf(column: SQL, bounds: Readonly<Record<string, { min: number; max: number }>>): SQL {
  const cases = Object.entries(bounds).map(
    ([name, range]) => sql`WHEN ${column} BETWEEN ${range.min} AND ${range.max} THEN ${name}`,
  );
  return sql`(CASE ${sql.join(cases, sql` `)} END)`;
}

const WIDTH_RANGE = rangeOf(sql`cards.width_cm`, WIDTH_RANGE_BOUNDS);
const DENSITY_RANGE = rangeOf(sql`cards.density_gsm`, DENSITY_RANGE_BOUNDS);

/** Prices as customers read them: per metre for fabric. */
function saleOfVariant(variant: {
  priceAmount: number;
  normalPrice: number;
  currency: string;
  measure: Measure;
  saleEndsOn: string | null;
}) {
  const shown = (amount: number) => (variant.measure === 'length' ? pricePerMetre(amount) : amount);
  return toProductSale(
    {
      current: shown(variant.priceAmount),
      normal: shown(variant.normalPrice),
      currency: variant.currency,
    },
    variant.saleEndsOn,
  );
}

/** Values as a SQL array (bound parameters, never inlined). */
function sqlArray(values: readonly string[], type: 'text' | 'uuid'): SQL {
  return sql`ARRAY[${sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  )}]::${sql.raw(type)}[]`;
}

const textArray = (values: readonly string[]) => sqlArray(values, 'text');
const uuidArray = (values: readonly string[]) => sqlArray(values, 'uuid');

/**
 * The conditions on the cards for the query's filters, leaving out `except`'s own group: a
 * group's counts are what ticking one more of its values would show. Several values in a group
 * match any of them.
 */
function cardFilters(query: StoreProductFacetsQuery, except?: FacetGroup): SQL[] {
  const listed = (group: FacetGroup, values: readonly string[] | undefined, condition: SQL) =>
    group === except || values === undefined || values.length === 0 ? undefined : condition;
  return [
    query.minPrice === undefined ? undefined : sql`cards.price_amount >= ${query.minPrice}`,
    query.maxPrice === undefined ? undefined : sql`cards.price_amount <= ${query.maxPrice}`,
    query.inStock === true ? sql`cards.in_stock` : undefined,
    listed('fibre', query.fibre, sql`cards.fibre_group = ANY(${textArray(query.fibre ?? [])})`),
    listed('color', query.color, sql`cards.color_families && ${textArray(query.color ?? [])}`),
    listed('pattern', query.pattern, sql`cards.pattern = ANY(${textArray(query.pattern ?? [])})`),
    listed('width', query.width, sql`${WIDTH_RANGE} = ANY(${textArray(query.width ?? [])})`),
    listed(
      'density',
      query.density,
      sql`${DENSITY_RANGE} = ANY(${textArray(query.density ?? [])})`,
    ),
  ].filter((filter): filter is SQL => filter !== undefined);
}

/** The variants `v` of a product `p` its card is about; a product without any is not listed. */
function variantsOf(query: StoreProductFacetsQuery): SQL {
  return sql`v.product_id = p.id AND v.deleted_at IS NULL
    ${query.onSale === true ? sql`AND ${V_ON_SALE}` : sql``}`;
}

/** A search or a filter, not just a category to browse: these have their own limit (ADR 0014). */
export function searchesOrFilters(query: StoreProductFacetsQuery): boolean {
  return query.q !== undefined || cardFilters(query).length > 0;
}

function whereAll(filters: readonly SQL[]): SQL {
  return filters.length === 0 ? sql`` : sql`WHERE ${sql.join([...filters], sql` AND `)}`;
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
    (sort !== 'relevance') === (cursor.inStock !== undefined) &&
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
 * A list is what is in stock and then what is sold out (#779), each a query of its own: sorted by
 * both, Postgres would work out the stock of every product before it showed the newest 24. A
 * search by relevance is one part: the best match comes first, sold out or not.
 */
function listParts(
  sort: StoreProductSort,
  after: Cursor | undefined,
): { only?: SQL; after: Cursor | undefined }[] {
  if (sort === 'relevance') return [{ after }];
  const soldOut = sql`NOT cards.in_stock`;
  if (after?.inStock === false) return [{ only: soldOut, after }];
  return [
    { only: sql`cards.in_stock`, after },
    { only: soldOut, after: undefined },
  ];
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

  private async imagesWithLinks(
    images: readonly StoredImage[],
    locale: Locale,
  ): Promise<ProductImage[]> {
    const linkOf = await photoLinks(
      this.db,
      this.storage,
      images.map((image) => image.s3Key),
    );
    return images.map((image) => toStoreImage(image, linkOf, locale));
  }

  async categories(locale: Locale): Promise<StoreCategoryList> {
    return { items: await this.summariesOf(locale) };
  }

  /** Categories with their totals and image, in menu order: all of them, or only `ids`. */
  private async summariesOf(locale: Locale, ids?: readonly string[]): Promise<StoreCategory[]> {
    const result = await this.db.execute(
      categorySummaries(this.inventory.availableQuantities(), ids),
    );
    const rows = z.array(categorySummaryRowSchema).parse(result.rows);
    const linkOf = await photoLinks(
      this.db,
      this.storage,
      rows.flatMap((row) => (row.image_key === null ? [] : [row.image_key])),
    );
    return rows.map((row) => {
      // One measure, or there is no price to compare: a metre is not a piece.
      const measure = row.measures === 1 ? row.measure : null;
      return {
        id: row.id,
        parentId: row.parent_id,
        slug: row.slug,
        name: resolveText(row.name, locale),
        sortOrder: row.sort_order,
        productCount: row.product_count ?? 0,
        measure,
        priceFrom:
          measure === null || row.price_amount === null || row.currency === null
            ? null
            : { amount: row.price_amount, currency: row.currency },
        ...imageFields(row.image_key === null ? null : linkOf(row.image_key)),
        languages: languagesOf(row.name),
      };
    });
  }

  /**
   * What the search panel shows while a customer types (#395): a few categories and products,
   * found by the catalog's own search, so nothing appears here that its page would not show.
   */
  async suggestions({
    q,
    locale,
  }: StoreSuggestionsQuery): Promise<Omit<StoreSuggestions, 'searches'>> {
    const search = searchTerms(q);
    const ids = await this.bestMatches(search, MAX_SUGGESTED_PRODUCTS);
    const cards = await this.cards(
      { locale },
      { ...search, match: sql`p.id = ANY(${uuidArray(ids)})` },
    );
    // What can be bought now comes first (decision 3), then the best match.
    const found = await this.db.execute(sql`
      ${cards}
      SELECT * FROM cards ORDER BY cards.in_stock DESC, cards.rank DESC, cards.id DESC
      LIMIT ${MAX_SUGGESTED_PRODUCTS}
    `);
    return {
      categories: await this.suggestedCategories(q, locale),
      products: await this.toSummaries(z.array(cardRowSchema).parse(found.rows), locale),
    };
  }

  /**
   * The `count` best matches in stock and the `count` best of all, so that the first cover the
   * suggestions and the second fill them up. Matches are ranked first and their stock is read in
   * that order until enough are found: two letters can match the whole shop (#548).
   */
  private async bestMatches(search: { match: SQL; rank: SQL }, count: number): Promise<string[]> {
    const best = (condition: SQL) => sql`(
      SELECT r.id FROM (SELECT * FROM ranked ORDER BY rank DESC, id DESC) r
      WHERE ${condition}
      ORDER BY r.rank DESC, r.id DESC
      LIMIT ${count}
    )`;
    // Aggregates, not EXISTS: Postgres turns that into one scan of the whole shop (#425 N4).
    const inStock = sql`(
      SELECT coalesce(bool_or(stock.available >= v.min_quantity), false)
      FROM product_variants v
      JOIN (${this.inventory.availableQuantities()}) stock ON stock.variant_id = v.id
      WHERE v.product_id = r.id AND v.deleted_at IS NULL
    )`;
    const hasVariant = sql`(
      SELECT count(*) > 0 FROM product_variants v
      WHERE v.product_id = r.id AND v.deleted_at IS NULL
    )`;
    // Which products are visible must match `cards`, which reads the result once more.
    const result = await this.db.execute(sql`
      WITH ranked AS MATERIALIZED (
        SELECT p.id, ${search.rank} AS rank
        FROM products p
        JOIN categories c ON c.id = p.category_id AND c.deleted_at IS NULL
        WHERE p.status = 'active' AND p.deleted_at IS NULL AND ${search.match}
      )
      ${best(inStock)} UNION ${best(hasVariant)}
    `);
    return z
      .array(z.object({ id: z.uuid() }))
      .parse(result.rows)
      .map(({ id }) => id);
  }

  /** Named by a word of `q` before by a likely typo, then fabric first (decision 10). */
  private async suggestedCategories(q: string, locale: Locale): Promise<StoreCategory[]> {
    const result = await this.db.execute(matchingCategories(q));
    const matches = z.array(z.object({ id: z.uuid(), by_word: z.boolean() })).parse(result.rows);
    if (matches.length === 0) return [];
    const byWord = new Map(matches.map((match) => [match.id, match.by_word]));
    const order = (category: StoreCategory) =>
      (byWord.get(category.id) === true ? 0 : 2) + (category.measure === 'length' ? 0 : 1);
    return (await this.summariesOf(locale, [...byWord.keys()]))
      .filter((category) => category.productCount > 0)
      .sort((a, b) => order(a) - order(b))
      .slice(0, MAX_SUGGESTED_CATEGORIES);
  }

  /** Whether customers can see anything on sale today (#752). */
  async sales(): Promise<StoreSales> {
    const result = await this.db.execute(sql`
      SELECT EXISTS (
        SELECT 1 FROM product_variants v
        JOIN products p ON p.id = v.product_id AND p.status = 'active' AND p.deleted_at IS NULL
        JOIN categories c ON c.id = p.category_id AND c.deleted_at IS NULL
        WHERE v.deleted_at IS NULL AND ${V_ON_SALE}
      ) AS active
    `);
    return storeSalesSchema.parse(result.rows[0]);
  }

  /** The address of every product customers can see, sold out or not, newest first (#801). */
  async productAddresses(): Promise<StoreProductAddresses> {
    const result = await this.db.execute(sql`
      SELECT p.slug, p.name FROM products p
      JOIN categories c ON c.id = p.category_id AND c.deleted_at IS NULL
      WHERE p.status = 'active' AND p.deleted_at IS NULL AND EXISTS (
        SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.deleted_at IS NULL
      )
      ORDER BY p.id DESC LIMIT ${MAX_PRODUCT_ADDRESSES}
    `);
    const rows = z
      .array(z.object({ slug: z.string(), name: localizedTextSchema }))
      .parse(result.rows);
    return { items: rows.map(({ slug, name }) => ({ slug, languages: languagesOf(name) })) };
  }

  /** "Популярні тканини" (ADR 0036): bought by the most customers first, only what is in stock. */
  async popularFabrics(locale: Locale): Promise<StorePopularFabrics> {
    const cards = await this.cards({ locale }, undefined);
    const found = await this.db.execute(sql`
      ${cards}
      SELECT cards.* FROM cards
      JOIN product_popularity popularity ON popularity.product_id = cards.id
      WHERE cards.in_stock AND cards.measure = 'length'
        AND popularity.buyers >= ${MIN_FABRIC_BUYERS}
      ORDER BY popularity.buyers DESC, cards.id DESC
      LIMIT ${MAX_POPULAR_FABRICS}
    `);
    return { items: await this.toSummaries(z.array(cardRowSchema).parse(found.rows), locale) };
  }

  private async toSummaries(
    rows: readonly z.infer<typeof cardRowSchema>[],
    locale: Locale,
  ): Promise<ProductSummary[]> {
    const images = await firstImages(
      this.db,
      rows.map((row) => row.id),
    );
    const linkOf = await photoLinks(
      this.db,
      this.storage,
      [...images.values()].map((image) => image.s3Key),
    );
    return rows.map((row) => {
      const image = images.get(row.id);
      return {
        id: row.id,
        slug: row.slug,
        name: resolveText(row.name, locale),
        categoryId: row.category_id,
        measure: row.measure,
        priceFrom: { amount: row.price_amount, currency: row.currency },
        sale: toProductSale(
          { current: row.price_amount, normal: row.normal_price, currency: row.currency },
          row.sale_ends_on,
        ),
        image: image === undefined ? null : toStoreImage(image, linkOf, locale),
        inStock: row.in_stock,
        composition: row.composition,
        widthCm: row.width_cm,
        swatches: [...new Set(row.swatches)],
        languages: languagesOf(row.name),
      };
    });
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

    const cards = await this.cards(query, search);
    const filters = cardFilters(query);
    const rows: z.infer<typeof cardRowSchema>[] = [];
    for (const part of listParts(sort, after)) {
      const missing = query.limit + 1 - rows.length;
      if (missing === 0) break;
      const { order, after: afterCursor } = ordering(sort, part.after);
      // One that sells out between the two queries would come in both.
      const listed = rows.map(({ id }) => id);
      const again =
        listed.length > 0 ? sql`cards.id <> ALL(${sqlArray(listed, 'uuid')})` : undefined;
      const conditions = [...filters, part.only, afterCursor, again].filter(
        (condition) => condition !== undefined,
      );
      const result = await this.db.execute(sql`
        ${cards} SELECT * FROM cards ${whereAll(conditions)} ORDER BY ${order} LIMIT ${missing}
      `);
      rows.push(...z.array(cardRowSchema).parse(result.rows));
    }
    const total = await this.total(query, search);

    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    const nextCursor =
      rows.length > query.limit && last !== undefined
        ? encodeCursor({
            sort,
            id: last.id,
            ...(sort !== 'relevance' && { inStock: last.in_stock }),
            ...((sort === 'price_asc' || sort === 'price_desc') && { price: last.price_amount }),
            ...(sort === 'relevance' && last.rank !== null && { rank: last.rank }),
          })
        : null;
    return {
      items: await this.toSummaries(page, query.locale),
      nextCursor,
      total,
    };
  }

  /** How many products the whole list has, over all its pages. */
  private async total(
    query: StoreProductFacetsQuery,
    search: { match: SQL; rank: SQL } | undefined,
  ): Promise<number> {
    const filters = cardFilters(query);
    // Without filters nothing of the cards matters, so their prices are not worked out. With them,
    // not the cards' other columns, or the stock of every product would be read for it.
    const counted = await this.db.execute(
      filters.length === 0
        ? sql`
          SELECT count(*) AS total
          FROM products p
          JOIN categories c ON c.id = p.category_id AND c.deleted_at IS NULL
          WHERE ${await this.visible(query, search)}
            AND EXISTS (SELECT 1 FROM product_variants v WHERE ${variantsOf(query)})`
        : sql`${await this.cards(query, search, 'counts')}
          SELECT count(*) AS total FROM cards ${whereAll(filters)}`,
    );
    return z.object({ total: z.coerce.number().int() }).parse(counted.rows[0]).total;
  }

  /** Which products `p` a list is about: those customers see, in its category and search. */
  private async visible(
    query: StoreProductFacetsQuery,
    search: { match: SQL } | undefined,
  ): Promise<SQL> {
    // The ids are looked up first: inside the query, Postgres worked out the colours or stock of
    // every product in the shop before it looked at the category (#425 N4).
    const scope =
      query.category === undefined
        ? undefined
        : sql`p.category_id = ANY(${uuidArray(await this.categoryIds(query.category))})`;
    return sql`p.status = 'active' AND p.deleted_at IS NULL
      ${scope === undefined ? sql`` : sql`AND ${scope}`}
      ${search === undefined ? sql`` : sql`AND ${search.match}`}`;
  }

  /**
   * How many products each filter option would show (ADR 0033, decision 7): one query, each
   * group counted with every filter but its own, and the total with all of them.
   */
  async facets(query: StoreProductFacetsQuery): Promise<StoreProductFacets> {
    const search = query.q === undefined ? undefined : searchTerms(query.q);
    const cards = await this.cards(query, search, 'counts');
    const counted = (facet: FacetGroup, value: SQL, from: SQL = sql`cards`) => sql`
      SELECT ${facet} AS facet, ${value} AS value, count(*) AS count
      FROM ${from} ${whereAll(cardFilters(query, facet))}
      GROUP BY 2`;
    const result = await this.db.execute(sql`
      ${cards}
      ${counted('fibre', sql`cards.fibre_group`)}
      UNION ALL ${counted('color', sql`family`, sql`cards CROSS JOIN LATERAL unnest(cards.color_families) family`)}
      UNION ALL ${counted('pattern', sql`cards.pattern`)}
      UNION ALL ${counted('width', WIDTH_RANGE)}
      UNION ALL ${counted('density', DENSITY_RANGE)}
      UNION ALL SELECT 'total', NULL, count(*) FROM cards ${whereAll(cardFilters(query))}
      -- Pieces and fabric in the category or search, before any filter (#381).
      UNION ALL SELECT 'measure', cards.measure, count(*) FROM cards GROUP BY 2
    `);
    const rows = z.array(facetRowSchema).parse(result.rows);
    const countOf = (facet: FacetGroup | 'measure', value: string) =>
      rows.find((row) => row.facet === facet && row.value === value)?.count ?? 0;
    const options = <T extends string>(facet: FacetGroup | 'measure', values: readonly T[]) =>
      values.map((value) => ({ value, count: countOf(facet, value) }));
    return {
      total: rows.find((row) => row.facet === 'total')?.count ?? 0,
      fibre: options('fibre', FIBRE_GROUPS),
      color: options('color', COLOR_FAMILIES),
      pattern: options('pattern', PATTERNS),
      width: options('width', WIDTH_RANGES),
      density: options('density', DENSITY_RANGES),
      measure: options('measure', MEASURES),
    };
  }

  /**
   * `WITH cards AS (...)`: one row per product the storefront shows in the query's category and
   * search, with what the card and the filters need. Filters apply to these rows. With `counts`,
   * only what the filters read: Postgres would work out every other column too, because the
   * counts read these rows several times (#425 N4).
   */
  private async cards(
    query: StoreProductFacetsQuery,
    search: { match: SQL; rank: SQL } | undefined,
    columns: 'card' | 'counts' = 'card',
  ): Promise<SQL> {
    const stock = sql`(${this.inventory.availableQuantities()}) stock ON stock.variant_id = v.id`;
    // The price depends on what is in stock, so counting by price needs the stock too.
    const byStock =
      columns === 'card' ||
      query.inStock === true ||
      query.minPrice !== undefined ||
      query.maxPrice !== undefined;
    const cardOnly = sql`
      p.slug, p.name, p.category_id, cheapest.currency, cheapest.normal_price, cheapest.sale_ends_on,
      ${search === undefined ? sql`NULL::numeric` : search.rank} AS rank,
      coalesce(d.composition, '[]'::jsonb) AS composition,
      ARRAY(
        SELECT v.swatch_hex FROM product_variants v
        WHERE v.product_id = p.id AND v.deleted_at IS NULL AND v.swatch_hex IS NOT NULL
        ORDER BY v.created_at, v.id
      ) AS swatches,`;
    // Every outer column is written with its alias ("p.id"): inside a subquery, a bare "id"
    // would mean the subquery's own table (the bug found in #78).
    return sql`
      WITH cards AS (
        SELECT p.id, cheapest.price_amount, cheapest.measure, cheapest.in_stock,
          ${columns === 'card' ? cardOnly : sql``}
          -- Details and colours (ADR 0033); the join is on product_details' key.
          d.fibre_group, d.width_cm, d.density_gsm, d.pattern,
          -- With "in stock", only the colours that are: "blue" and "in stock" is one wish (#425 N14).
          ARRAY(
            SELECT DISTINCT family FROM product_variants v
            ${query.inStock === true ? sql`JOIN ${stock} AND stock.available >= v.min_quantity` : sql``}
            CROSS JOIN LATERAL unnest(v.color_families) family
            WHERE v.product_id = p.id AND v.deleted_at IS NULL
          ) AS color_families
        FROM products p
        JOIN categories c ON c.id = p.category_id AND c.deleted_at IS NULL
        LEFT JOIN product_details d ON d.product_id = p.id
        -- The price customers read and filter by: per piece, or per metre for fabric, whose
        -- stored price is per 10 cm (ADR 0032). A product's variants share one measure. The
        -- cheapest variant that can be bought; of all of them only when none can (#432 Q9).
        JOIN LATERAL (
          SELECT ${CURRENT_PRICE_OF_V} * CASE v.measure WHEN 'length' THEN ${STEPS_PER_METRE} ELSE 1 END
              AS price_amount,
            v.price_amount * CASE v.measure WHEN 'length' THEN ${STEPS_PER_METRE} ELSE 1 END
              AS normal_price,
            CASE WHEN ${V_ON_SALE} THEN v.sale_ends_on::text END AS sale_ends_on,
            v.currency, v.measure,
            -- One quantity of a piece, one minimum cut of fabric (ADR 0032).
            ${byStock ? sql`coalesce(stock.available >= v.min_quantity, false)` : sql`false`} AS in_stock
          FROM product_variants v
          ${byStock ? sql`LEFT JOIN ${stock}` : sql``}
          WHERE ${variantsOf(query)}
          ORDER BY in_stock DESC, price_amount, v.id
          LIMIT 1
        ) cheapest ON true
        WHERE ${await this.visible(query, search)}
      )
    `;
  }

  /** A category by its address now or before (#626); the answer has the current one. */
  async category(slug: string, locale: Locale): Promise<CategoryDetail> {
    const [row] = await this.db
      .select({
        id: categories.id,
        parentId: categories.parentId,
        slug: categories.slug,
        name: categories.name,
        description: categories.description,
        seoTitle: categories.seoTitle,
        seoDescription: categories.seoDescription,
        sortOrder: categories.sortOrder,
      })
      .from(categories)
      .where(and(categoryHasOrHadSlug(slug), isNull(categories.deletedAt)));
    if (row === undefined) throw notFound('category');
    return {
      ...row,
      name: resolveText(row.name, locale),
      ...descriptionFields(row.description, locale),
      ...searchFields(row, locale),
      languages: languagesOf(row.name),
    };
  }

  /** The category and every category below it (#80, decision 3); 404 when there is none. */
  private async categoryIds(slug: string): Promise<string[]> {
    const [category] = await this.db
      .select({ id: categories.id })
      .from(categories)
      .where(and(categoryHasOrHadSlug(slug), isNull(categories.deletedAt)));
    if (category === undefined) throw notFound('category');
    const result = await this.db.execute(categoryScope(category.id));
    return z
      .array(z.object({ id: z.uuid() }))
      .parse(result.rows)
      .map(({ id }) => id);
  }

  /** A product by its address now or before (#626); the answer has the current one. */
  async product(slug: string, locale: Locale): Promise<ProductDetail> {
    const [row] = await this.db
      .select({
        id: products.id,
        slug: products.slug,
        name: products.name,
        description: products.description,
        seoTitle: products.seoTitle,
        seoDescription: products.seoDescription,
        samplePriceAmount: products.samplePriceAmount,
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
          productHasOrHadSlug(slug),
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
        priceAmount: CURRENT_PRICE,
        normalPrice: productVariants.priceAmount,
        saleEndsOn: productVariants.saleEndsOn,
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
      ...descriptionFields(row.description, locale),
      ...searchFields(row, locale),
      languages: languagesOf(row.name),
      category,
      details: details === null ? null : toStoreDetails(details, locale),
      samplePrice: samplePriceOf(row.samplePriceAmount),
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
        sale: saleOfVariant(variant),
        attributes: variant.attributes,
        colorFamilies: variant.colorFamilies,
        swatchHex: variant.swatchHex,
        // One quantity of a piece, one minimum cut of fabric (ADR 0032).
        inStock: (stock.get(variant.id)?.available ?? 0) >= variant.minQuantity,
      })),
      images: await this.imagesWithLinks(await imagesOf(this.db, row.id), locale),
    };
  }
}
