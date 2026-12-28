import { z } from 'zod';

import { uuidInputSchema } from '../common/ids.js';
import { localizedTextSchema } from '../common/localized-text.js';
import { versionSchema } from './admin-categories.js';
import {
  adminProductListQuerySchema,
  priceInputSchema,
  productStatusSchema,
  samplePriceInputSchema,
  skuSchema,
} from './admin-products.js';
import { MAX_KOPIYKAS, moneySchema, variantAttributesSchema } from './catalog.js';
import { measureSchema, STEPS_PER_METRE } from './measure.js';

/** The most products one bulk edit takes (#725). */
export const MAX_BULK_PRODUCTS = 200;

const eachOnce = (ids: readonly string[]) => new Set(ids).size === ids.length;

/** How a price changes. What staff see is what they give: per piece, or per metre of fabric. */
const priceChangeOptions = [
  z.strictObject({
    how: z.literal('percent'),
    /** Hundredths of a percent, so that 7.5% is a whole number: 750. */
    basisPoints: z
      .int()
      .gt(-10_000)
      .max(100_000)
      .refine((value) => value !== 0, 'A change of nothing.'),
  }),
  z.strictObject({
    how: z.literal('amount'),
    /** Kopiykas to add; negative to take off. */
    amount: z
      .int()
      .min(-MAX_KOPIYKAS)
      .max(MAX_KOPIYKAS)
      .refine((value) => value !== 0, 'A change of nothing.'),
  }),
  z.strictObject({
    how: z.literal('fixed'),
    /** A multiple of 10 kopiykas, as a price per metre has to be (ADR 0032). */
    amount: z
      .int()
      .min(1)
      .max(MAX_KOPIYKAS)
      .refine((amount) => amount % STEPS_PER_METRE === 0, 'A multiple of 10 kopiykas.'),
  }),
] as const;

export const bulkPriceChangeSchema = z
  .discriminatedUnion('how', priceChangeOptions)
  .meta({ id: 'BulkPriceChange' });

export type BulkPriceChange = z.infer<typeof bulkPriceChangeSchema>;

/** One kind of change for every chosen product. */
export const bulkProductChangeSchema = z
  .discriminatedUnion('field', [
    z.strictObject({ field: z.literal('status'), status: productStatusSchema }),
    z.strictObject({ field: z.literal('category'), categoryId: uuidInputSchema }),
    /** Every variant's price. */
    z.strictObject({ field: z.literal('price'), change: bulkPriceChangeSchema }),
    /** `null` stops offering samples. */
    z.strictObject({ field: z.literal('samplePrice'), change: bulkPriceChangeSchema.nullable() }),
  ])
  .meta({ id: 'BulkProductChange' });

export type BulkProductChange = z.infer<typeof bulkProductChangeSchema>;

/** `POST /admin/products/bulk/preview` (#725): what a change would do. Saves nothing. */
export const bulkProductPreviewRequestSchema = z
  .strictObject({
    /** These products, or all that the list finds with this filter. */
    products: z.union([
      z.strictObject({
        ids: z
          .array(uuidInputSchema)
          .min(1)
          .max(MAX_BULK_PRODUCTS)
          .refine(eachOnce, 'Each product once.'),
      }),
      z.strictObject({
        filter: z.strictObject(
          adminProductListQuerySchema.pick({ categoryId: true, status: true, q: true }).shape,
        ),
      }),
    ]),
    change: bulkProductChangeSchema,
  })
  .meta({ id: 'BulkProductPreviewRequest' });

export type BulkProductPreviewRequest = z.infer<typeof bulkProductPreviewRequestSchema>;

/** Why a product cannot take the change, or has nothing to change. */
export const BULK_PREVIEW_PROBLEMS = [
  /** It is so already. */
  'unchanged',
  /** A price would be nothing or less. */
  'price_too_low',
  'price_too_high',
  /** Not above the price of a sale that is on or planned (#752). */
  'below_sale_price',
  /** Only fabric sold by length has samples. */
  'not_sold_by_length',
  /** No sample price to raise or lower. */
  'no_sample_price',
] as const;

export type BulkPreviewProblem = (typeof BULK_PREVIEW_PROBLEMS)[number];

const bulkProductValuesSchema = z.object({
  status: productStatusSchema.optional(),
  categoryId: z.uuid().optional(),
  samplePrice: moneySchema.nullable().optional(),
});

export const bulkProductPreviewItemSchema = z
  .object({
    productId: z.uuid(),
    version: versionSchema,
    name: localizedTextSchema,
    measure: measureSchema,
    /** The product's own field that changes: as it is, and as it would be. */
    before: bulkProductValuesSchema,
    after: bulkProductValuesSchema,
    /** The variants whose price changes; per piece, or per metre of fabric. */
    variants: z.array(
      z.object({
        id: z.uuid(),
        version: versionSchema,
        sku: skuSchema,
        attributes: variantAttributesSchema,
        before: moneySchema,
        after: moneySchema,
      }),
    ),
    /** Then `after` and `variants` are empty: the product stays as it is. */
    problem: z.enum(BULK_PREVIEW_PROBLEMS).nullable(),
    /** What customers would miss once it is on sale. Not a reason to refuse. */
    warnings: z.array(z.enum(['no_photo', 'no_stock'])),
  })
  .meta({ id: 'BulkProductPreviewItem' });

export type BulkProductPreviewItem = z.infer<typeof bulkProductPreviewItemSchema>;

export const bulkProductPreviewSchema = z
  .object({ items: z.array(bulkProductPreviewItemSchema) })
  .meta({ id: 'BulkProductPreview' });

export type BulkProductPreview = z.infer<typeof bulkProductPreviewSchema>;

export const bulkProductEditSchema = z
  .strictObject({
    productId: uuidInputSchema,
    /** Checked when one of the product's own fields is sent; a variant has its own. */
    version: versionSchema,
    status: productStatusSchema.optional(),
    categoryId: uuidInputSchema.optional(),
    samplePrice: samplePriceInputSchema.nullable().optional(),
    variants: z
      .array(
        z.strictObject({
          id: uuidInputSchema,
          version: versionSchema,
          /** Per piece, or per metre of fabric. */
          price: priceInputSchema,
        }),
      )
      .max(100)
      .refine((variants) => eachOnce(variants.map(({ id }) => id)), 'Each variant once.')
      .default([]),
  })
  .refine(
    ({ status, categoryId, samplePrice, variants }) =>
      variants.length > 0 || [status, categoryId, samplePrice].some((value) => value !== undefined),
    'Nothing to change.',
  )
  .meta({ id: 'BulkProductEdit' });

export type BulkProductEdit = z.infer<typeof bulkProductEditSchema>;

/**
 * `POST /admin/products/bulk` (#725): the values to save, as the preview showed them. Sent again
 * with the old values and the new versions, it takes a bulk edit back.
 */
export const bulkProductRequestSchema = z
  .strictObject({
    products: z
      .array(bulkProductEditSchema)
      .min(1)
      .max(MAX_BULK_PRODUCTS)
      .refine(
        (products) => eachOnce(products.map(({ productId }) => productId)),
        'Each product once.',
      ),
  })
  .meta({ id: 'BulkProductRequest' });

export type BulkProductRequest = z.infer<typeof bulkProductRequestSchema>;

export const BULK_PRODUCT_OUTCOMES = [
  'changed',
  /** It had these values already. */
  'unchanged',
  /** Someone changed it since the preview. */
  'stale_version',
  /** It, or one of its variants, was deleted. */
  'not_found',
  'unknown_category',
  /** The values do not fit the product, e.g. a sample price for pieces. */
  'invalid',
  /** Our own error, reported; the product is as it was. */
  'failed',
] as const;

export type BulkProductOutcome = (typeof BULK_PRODUCT_OUTCOMES)[number];

export const bulkProductResultSchema = z
  .object({
    productId: z.uuid(),
    outcome: z.enum(BULK_PRODUCT_OUTCOMES),
    /** The versions now, of what was sent; `null` and empty when refused. */
    version: versionSchema.nullable(),
    variants: z.array(z.object({ id: z.uuid(), version: versionSchema })),
  })
  .meta({ id: 'BulkProductResult' });

export type BulkProductResult = z.infer<typeof bulkProductResultSchema>;

export const bulkProductResponseSchema = z
  .object({ results: z.array(bulkProductResultSchema) })
  .meta({ id: 'BulkProductResponse' });

export type BulkProductResponse = z.infer<typeof bulkProductResponseSchema>;
