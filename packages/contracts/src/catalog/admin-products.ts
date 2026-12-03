import { z } from 'zod';

import {
  localizedLongTextInputSchema,
  localizedTextInputSchema,
  localizedTextSchema,
  slugSchema,
} from '../common/localized-text.js';
import { paginatedSchema, paginationQuerySchema } from '../common/pagination.js';
import { versionSchema } from './admin-categories.js';
import { adminProductImageSchema } from './admin-images.js';
import { stockSchema } from '../inventory/stock.js';
import { moneySchema, variantAttributesSchema } from './catalog.js';
import { uuidInputSchema } from '../common/ids.js';

/**
 * Product statuses (#73): `draft` while being prepared, `active` on sale, `archived` hidden
 * from the storefront but kept for staff. Moves between them are free. The one list.
 */
export const PRODUCT_STATUSES = ['draft', 'active', 'archived'] as const;

export const productStatusSchema = z.enum(PRODUCT_STATUSES).meta({ id: 'ProductStatus' });

export type ProductStatus = z.infer<typeof productStatusSchema>;

/** Same rule as the `product_variants_sku_format` CHECK. */
export const skuSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/)
  .meta({ id: 'Sku', description: 'Typed by staff, unique across all products ever.' });

/** A price in kopiykas. Only UAH for now; the shape leaves room for other currencies. */
export const priceInputSchema = z
  .strictObject({
    // Fits the `integer` column (2^31 - 1 kopiykas, about 21 million UAH).
    amount: z.int().min(0).max(2_147_483_647),
    currency: z.literal('UAH'),
  })
  .meta({ id: 'PriceInput' });

export const adminVariantSchema = z
  .object({
    id: z.uuid(),
    productId: z.uuid(),
    sku: skuSchema,
    price: moneySchema,
    attributes: variantAttributesSchema,
    /** From the inventory module (#77). */
    stock: stockSchema,
    version: versionSchema,
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'AdminVariant' });

export type AdminVariant = z.infer<typeof adminVariantSchema>;

const adminProductFields = {
  id: z.uuid(),
  categoryId: z.uuid(),
  slug: slugSchema,
  name: localizedTextSchema,
  description: localizedTextSchema.nullable(),
  status: productStatusSchema,
  version: versionSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
};

/** A product as staff see it, with its variants and images (in display order). */
export const adminProductSchema = z
  .object({
    ...adminProductFields,
    variants: z.array(adminVariantSchema).min(1),
    images: z.array(adminProductImageSchema),
  })
  .meta({ id: 'AdminProduct' });

export type AdminProduct = z.infer<typeof adminProductSchema>;

/** A row in the staff product list. */
export const adminProductSummarySchema = z
  .object({ ...adminProductFields, variantCount: z.int().min(1) })
  .meta({ id: 'AdminProductSummary' });

export type AdminProductSummary = z.infer<typeof adminProductSummarySchema>;

/** `GET /admin/products`: newest first; `q` matches the Ukrainian name or a SKU. */
export const adminProductListQuerySchema = paginationQuerySchema.extend({
  categoryId: uuidInputSchema.optional(),
  status: productStatusSchema.optional(),
  q: z.string().trim().min(1).max(100).optional(),
});

export type AdminProductListQuery = z.infer<typeof adminProductListQuerySchema>;

export const adminProductListSchema = paginatedSchema(adminProductSummarySchema).meta({
  id: 'AdminProductList',
});

export type AdminProductList = z.infer<typeof adminProductListSchema>;

/** A new variant. Two variants of a product may not have the same attributes. */
export const variantInputSchema = z
  .strictObject({
    sku: skuSchema,
    price: priceInputSchema,
    attributes: variantAttributesSchema.default({}),
  })
  .meta({ id: 'VariantInput' });

export type VariantInput = z.infer<typeof variantInputSchema>;

export const createProductRequestSchema = z
  .strictObject({
    categoryId: uuidInputSchema,
    name: localizedTextInputSchema,
    description: localizedLongTextInputSchema.nullable().default(null),
    /** Generated from the Ukrainian name when omitted. */
    slug: slugSchema.optional(),
    status: productStatusSchema.default('draft'),
    variants: z.array(variantInputSchema).min(1).max(100),
  })
  .meta({ id: 'CreateProductRequest' });

export type CreateProductRequest = z.infer<typeof createProductRequestSchema>;

/** Only the fields to change, plus the version they are based on. */
export const updateProductRequestSchema = z
  .strictObject({
    version: versionSchema,
    categoryId: uuidInputSchema.optional(),
    name: localizedTextInputSchema.optional(),
    description: localizedLongTextInputSchema.nullable().optional(),
    slug: slugSchema.optional(),
    status: productStatusSchema.optional(),
  })
  .meta({ id: 'UpdateProductRequest' });

export type UpdateProductRequest = z.infer<typeof updateProductRequestSchema>;

export const updateVariantRequestSchema = z
  .strictObject({
    version: versionSchema,
    sku: skuSchema.optional(),
    price: priceInputSchema.optional(),
    attributes: variantAttributesSchema.optional(),
  })
  .meta({ id: 'UpdateVariantRequest' });

export type UpdateVariantRequest = z.infer<typeof updateVariantRequestSchema>;
