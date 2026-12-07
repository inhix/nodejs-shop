import { z } from 'zod';

import { slugSchema } from '../common/localized-text.js';
import { httpUrlSchema, lineTextSchema } from '../common/text.js';

/** The largest amount in kopiykas: fits the `integer` price columns (about 21 million UAH). */
export const MAX_KOPIYKAS = 2_147_483_647;

/** Money in minor units (kopiykas) and an ISO 4217 code. Never a float. */
export const moneySchema = z
  .object({
    amount: z.int().min(0),
    currency: z.string().regex(/^[A-Z]{3}$/),
  })
  .meta({ id: 'Money', description: '`amount` is in minor units: 12500 UAH = 125.00 грн.' });

export type Money = z.infer<typeof moneySchema>;

export const MAX_VARIANT_ATTRIBUTES = 20;

/**
 * What distinguishes one variant from another, e.g. `{ "size": "M", "color": "black" }`.
 * Which keys a category uses, and their translated labels, come with admin catalog management.
 */
export const variantAttributesSchema = z
  // Values show on the storefront, in the admin and on receipts: no invisible characters (#141).
  .record(z.string().regex(/^[a-z][a-z0-9_]{0,31}$/), lineTextSchema(100))
  .refine((attributes) => Object.keys(attributes).length <= MAX_VARIANT_ATTRIBUTES, {
    message: `At most ${String(MAX_VARIANT_ATTRIBUTES)} attributes`,
  })
  .meta({ id: 'VariantAttributes' });

export type VariantAttributes = z.infer<typeof variantAttributesSchema>;

// Storefront read models. Text is already in the request's language (falling back to `uk`).

export const categorySchema = z
  .object({
    id: z.uuid(),
    parentId: z.uuid().nullable(),
    slug: slugSchema,
    name: z.string(),
    sortOrder: z.int(),
  })
  .meta({ id: 'Category' });

export const productImageSchema = z
  .object({
    url: httpUrlSchema,
    alt: z.string().nullable(),
    variantId: z.uuid().nullable(),
  })
  .meta({ id: 'ProductImage' });

export const productVariantSchema = z
  .object({
    id: z.uuid(),
    sku: z.string(),
    price: moneySchema,
    attributes: variantAttributesSchema,
    /** Whether it can be ordered now. Customers never see stock counts (#80). */
    inStock: z.boolean(),
  })
  .meta({ id: 'ProductVariant' });

/** A product in a list: enough for a card in the catalog grid. */
export const productSummarySchema = z
  .object({
    id: z.uuid(),
    slug: slugSchema,
    name: z.string(),
    categoryId: z.uuid(),
    /** The lowest price among the product's variants ("від 1 250 грн"). */
    priceFrom: moneySchema,
    image: productImageSchema.nullable(),
    /** At least one variant can be ordered now. */
    inStock: z.boolean(),
  })
  .meta({ id: 'ProductSummary' });

/** A product page. */
export const productDetailSchema = z
  .object({
    id: z.uuid(),
    slug: slugSchema,
    name: z.string(),
    description: z.string().nullable(),
    category: categorySchema,
    variants: z.array(productVariantSchema).min(1),
    images: z.array(productImageSchema),
  })
  .meta({ id: 'ProductDetail' });

export type Category = z.infer<typeof categorySchema>;
export type ProductImage = z.infer<typeof productImageSchema>;
export type ProductVariant = z.infer<typeof productVariantSchema>;
export type ProductSummary = z.infer<typeof productSummarySchema>;
export type ProductDetail = z.infer<typeof productDetailSchema>;
