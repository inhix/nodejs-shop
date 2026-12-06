import { z } from 'zod';

import { localeSchema, slugSchema } from '../common/localized-text.js';
import { paginatedSchema, paginationQuerySchema } from '../common/pagination.js';
import { queryInteger } from '../common/query.js';
import { categorySchema, productSummarySchema } from './catalog.js';

/**
 * The storefront's read API (#80), under `/store/...`. Public; text comes back in one
 * language, falling back to Ukrainian where English is missing.
 */

/** `?locale=uk|en`, default `uk`. */
export const storeLocaleQuerySchema = z.strictObject({
  locale: localeSchema.default('uk'),
});

export type StoreLocaleQuery = z.infer<typeof storeLocaleQuerySchema>;

export const storeCategoryListSchema = z
  .object({ items: z.array(categorySchema) })
  .meta({ id: 'StoreCategoryList' });

export type StoreCategoryList = z.infer<typeof storeCategoryListSchema>;

/** `relevance` needs `q` (#82). */
export const STORE_PRODUCT_SORTS = ['relevance', 'newest', 'price_asc', 'price_desc'] as const;

export const storeProductSortSchema = z.enum(STORE_PRODUCT_SORTS).meta({ id: 'StoreProductSort' });

export type StoreProductSort = z.infer<typeof storeProductSortSchema>;

/** Fits the `integer` price columns. */
export const MAX_KOPIYKAS = 2_147_483_647;

const kopiykasSchema = queryInteger(z.int().min(0).max(MAX_KOPIYKAS));

/** `GET /store/products`. Prices are kopiykas, compared with each product's lowest price. */
export const storeProductListQuerySchema = paginationQuerySchema
  .extend({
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
    /** Default: `relevance` with `q`, otherwise `newest`. */
    sort: storeProductSortSchema.optional(),
  })
  .superRefine((query, context) => {
    // An inverted range matches nothing; say so instead of answering an empty page. The
    // storefront swaps the two before sending them (#128, Q4).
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
  });

export type StoreProductListQuery = z.infer<typeof storeProductListQuerySchema>;

export const storeProductListSchema = paginatedSchema(productSummarySchema).meta({
  id: 'StoreProductList',
});

export type StoreProductList = z.infer<typeof storeProductListSchema>;

/** `GET /store/products/{slug}`. */
export const storeProductParamsSchema = z.strictObject({ slug: slugSchema });

export type StoreProductParams = z.infer<typeof storeProductParamsSchema>;
