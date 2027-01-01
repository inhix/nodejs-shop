import { z } from 'zod';

import { localeSchema, slugSchema } from '../common/localized-text.js';
import { paginatedSchema, paginationQuerySchema } from '../common/pagination.js';
import { queryInteger } from '../common/query.js';
import { httpUrlSchema } from '../common/text.js';
import {
  MAX_KOPIYKAS,
  categorySchema,
  moneySchema,
  photoCopySchema,
  productSummarySchema,
  translatedInto,
} from './catalog.js';
import { measureSchema } from './measure.js';
import { MAX_SUGGESTED_SEARCHES } from './searches.js';
import {
  COLOR_FAMILIES,
  colorFamilySchema,
  DENSITY_RANGES,
  densityRangeSchema,
  FIBRE_GROUPS,
  fibreGroupSchema,
  PATTERNS,
  patternSchema,
  WIDTH_RANGES,
  widthRangeSchema,
} from './details.js';

/**
 * A filter that takes several values, sent as a repeated parameter (`?color=blue&color=white`):
 * one value arrives as a string, several as an array. Each value once, at most the list's length.
 */
function queryList<T extends z.ZodEnum>(schema: T, size: number) {
  return z.preprocess(
    (value) => (typeof value === 'string' ? [value] : value),
    z
      .array(schema)
      .max(size)
      .transform((values) => [...new Set(values)]),
  );
}

/**
 * The storefront's read API (#80), under `/store/...`. Public; text comes back in one
 * language, falling back to Ukrainian where a translation is missing.
 */

/** `?locale=uk|en`, default `uk`. */
export const storeLocaleQuerySchema = z.strictObject({
  locale: localeSchema.default('uk'),
});

export type StoreLocaleQuery = z.infer<typeof storeLocaleQuerySchema>;

/**
 * A category with what its row shows (#392). The numbers cover the products customers can see
 * in it and in every category below it, in stock or not: the category page's own total.
 */
export const storeCategorySchema = categorySchema
  .extend({
    productCount: z.int().min(0),
    /** What its products are sold by; `null` when empty, or when it mixes pieces and fabric. */
    measure: measureSchema.nullable(),
    /**
     * The lowest price in stock, or of all when everything is sold out (#432 Q9), per piece or per
     * metre of fabric; `null` when `measure` is.
     */
    priceFrom: moneySchema.nullable(),
    /** The category's own image, else its newest product's first; `null` when there is none. */
    imageUrl: httpUrlSchema.nullable(),
    /** Its smaller copies; empty without an image too. */
    imageCopies: z.array(photoCopySchema),
    ...translatedInto,
  })
  .meta({ id: 'StoreCategory' });

export type StoreCategory = z.infer<typeof storeCategorySchema>;

export const storeCategoryListSchema = z
  .object({ items: z.array(storeCategorySchema) })
  .meta({ id: 'StoreCategoryList' });

export type StoreCategoryList = z.infer<typeof storeCategoryListSchema>;

/** `relevance` needs `q` (#82). */
export const STORE_PRODUCT_SORTS = ['relevance', 'newest', 'price_asc', 'price_desc'] as const;

export const storeProductSortSchema = z.enum(STORE_PRODUCT_SORTS).meta({ id: 'StoreProductSort' });

export type StoreProductSort = z.infer<typeof storeProductSortSchema>;

const kopiykasSchema = queryInteger(z.int().min(0).max(MAX_KOPIYKAS));

/** The catalog's filters, shared by the list and its facets. */
const storeProductFilterFields = {
  locale: localeSchema.default('uk'),
  /**
   * Search (#82): words of the name (either language), the Latin slug or the description,
   * matched by word start; typos tolerated from 3 characters; SKUs by their start.
   */
  q: z.string().trim().min(1).max(100).optional(),
  /** A category's slug; its subcategories' products are included. */
  category: slugSchema.optional(),
  minPrice: kopiykasSchema.optional(),
  maxPrice: kopiykasSchema.optional(),
  /** `true`: only products with at least one variant in stock. */
  inStock: z
    .stringbool({ truthy: ['true'], falsy: ['false'] })
    // The document would show any string; only these two are accepted (#128).
    .meta({ enum: ['true', 'false'] })
    .optional(),
  /**
   * `true`: only products with a variant on sale today, each with its cheapest one (#752). Without
   * it, a product is shown with its cheapest variant, on sale or not.
   */
  onSale: z
    .stringbool({ truthy: ['true'], falsy: ['false'] })
    .meta({ enum: ['true', 'false'] })
    .optional(),
  /**
   * Catalog filters (ADR 0033). Several values in one filter match any of them; filters
   * combine. `fibre`: the main fibre (from 80%) or `mixed`. `color`: either of a variant's
   * families. `width` and `density`: ranges (`WIDTH_RANGE_BOUNDS`, `DENSITY_RANGE_BOUNDS`).
   */
  fibre: queryList(fibreGroupSchema, FIBRE_GROUPS.length).optional(),
  color: queryList(colorFamilySchema, COLOR_FAMILIES.length).optional(),
  pattern: queryList(patternSchema, PATTERNS.length).optional(),
  width: queryList(widthRangeSchema, WIDTH_RANGES.length).optional(),
  density: queryList(densityRangeSchema, DENSITY_RANGES.length).optional(),
};

/** An inverted price range matches nothing; say so instead of answering an empty page. */
function checkPriceRange(
  query: { minPrice?: number | undefined; maxPrice?: number | undefined },
  context: z.RefinementCtx,
): void {
  // The storefront swaps the two before sending them (#128, Q4).
  if (
    query.minPrice !== undefined &&
    query.maxPrice !== undefined &&
    query.minPrice > query.maxPrice
  ) {
    context.addIssue({
      code: 'custom',
      path: ['minPrice'],
      message: 'minPrice is greater than maxPrice.',
    });
  }
}

/** `GET /store/products`. Prices are kopiykas, compared with each product's `priceFrom`. */
export const storeProductListQuerySchema = paginationQuerySchema
  .extend({
    ...storeProductFilterFields,
    /**
     * Default: `relevance` with `q`, otherwise `newest`. All but `relevance` list what is sold out
     * last (#779).
     */
    sort: storeProductSortSchema.optional(),
  })
  .superRefine(checkPriceRange);

export type StoreProductListQuery = z.infer<typeof storeProductListQuerySchema>;

export const storeProductListSchema = paginatedSchema(productSummarySchema)
  .extend({
    /** How many products match, across all pages ("Показано 12 із 48"). */
    total: z.int().min(0),
  })
  .meta({ id: 'StoreProductList' });

/** `GET /store/products/facets`: the list's filters, without paging or sorting (refused). */
export const storeProductFacetsQuerySchema = z
  .strictObject(storeProductFilterFields)
  .superRefine(checkPriceRange);

export type StoreProductFacetsQuery = z.infer<typeof storeProductFacetsQuerySchema>;

function facetSchema<T extends z.ZodEnum>(value: T, id: string) {
  return z
    .array(z.object({ value, count: z.int().min(0) }))
    .meta({ id, description: 'Every option, in the filter order, with its count.' });
}

/**
 * How many products each filter option would show (decision 7): every filter applies except the
 * option's own group, so ticking Бавовна leaves Льон's count as it would be with Льон ticked
 * instead. `total` is the list's, with every filter.
 */
export const storeProductFacetsSchema = z
  .object({
    total: z.int().min(0),
    fibre: facetSchema(fibreGroupSchema, 'FibreFacet'),
    color: facetSchema(colorFamilySchema, 'ColorFacet'),
    pattern: facetSchema(patternSchema, 'PatternFacet'),
    width: facetSchema(widthRangeSchema, 'WidthFacet'),
    density: facetSchema(densityRangeSchema, 'DensityFacet'),
    /**
     * How many products of the category or search are pieces and how many fabric, before any
     * filter: the storefront offers the fabric filters only on a fabric listing (#381).
     */
    measure: facetSchema(measureSchema, 'MeasureFacet'),
  })
  .meta({ id: 'StoreProductFacets' });

export type StoreProductFacets = z.infer<typeof storeProductFacetsSchema>;

export type StoreProductList = z.infer<typeof storeProductListSchema>;

/** Most entries of each kind the search panel gets while typing (#395). */
export const MAX_SUGGESTED_CATEGORIES = 3;
export const MAX_SUGGESTED_PRODUCTS = 4;

/** `GET /store/suggestions`: from 2 characters, matched as the catalog's search matches. */
export const storeSuggestionsQuerySchema = z.strictObject({
  locale: localeSchema.default('uk'),
  q: z.string().trim().min(2).max(100),
});

export type StoreSuggestionsQuery = z.infer<typeof storeSuggestionsQuerySchema>;

export const storeSuggestionsSchema = z
  .object({
    /** Popular searches with a word starting like the text (ADR 0035). */
    searches: z.array(z.string()).max(MAX_SUGGESTED_SEARCHES),
    /** At any level, never empty ones; fabric first. */
    categories: z.array(storeCategorySchema).max(MAX_SUGGESTED_CATEGORIES),
    /** Best matches, those out of stock last. */
    products: z.array(productSummarySchema).max(MAX_SUGGESTED_PRODUCTS),
  })
  .meta({ id: 'StoreSuggestions' });

export type StoreSuggestions = z.infer<typeof storeSuggestionsSchema>;

/** `GET /store/categories/{slug}`. */
export const storeCategoryParamsSchema = z.strictObject({ slug: slugSchema });

export type StoreCategoryParams = z.infer<typeof storeCategoryParamsSchema>;

/** `GET /store/products/{slug}`. */
export const storeProductParamsSchema = z.strictObject({ slug: slugSchema });

export type StoreProductParams = z.infer<typeof storeProductParamsSchema>;

/**
 * Most fabrics `GET /store/popular-fabrics` returns: the home page's eight, and six more for
 * those it already shows as new.
 */
export const MAX_POPULAR_FABRICS = 14;

/** Bought by the most customers first (ADR 0036); how many bought is never public. */
/** `GET /store/sales`: whether the shop has a sale page to link to today (#752). */
export const storeSalesSchema = z.object({ active: z.boolean() }).meta({ id: 'StoreSales' });

export type StoreSales = z.infer<typeof storeSalesSchema>;

/** One sitemap file holds at most this many addresses. */
export const MAX_PRODUCT_ADDRESSES = 50_000;

/** `GET /store/product-addresses`: what the sitemap needs of every product, and no more (#801). */
export const storeProductAddressesSchema = z
  .object({
    items: z
      .array(
        z
          .object({ slug: slugSchema, languages: productSummarySchema.shape.languages })
          .meta({ id: 'StoreProductAddress' }),
      )
      .max(MAX_PRODUCT_ADDRESSES),
  })
  .meta({ id: 'StoreProductAddresses' });

export type StoreProductAddresses = z.infer<typeof storeProductAddressesSchema>;

export const storePopularFabricsSchema = z
  .object({ items: z.array(productSummarySchema).max(MAX_POPULAR_FABRICS) })
  .meta({ id: 'StorePopularFabrics' });

export type StorePopularFabrics = z.infer<typeof storePopularFabricsSchema>;
