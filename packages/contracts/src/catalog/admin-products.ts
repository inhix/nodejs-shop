import { z } from 'zod';

import {
  localizedLongTextInputSchema,
  localizedSearchDescriptionInputSchema,
  localizedTextInputSchema,
  localizedTextSchema,
  slugSchema,
  TRANSLATION_LOCALES,
} from '../common/localized-text.js';
import { paginatedSchema, paginationQuerySchema } from '../common/pagination.js';
import { httpUrlSchema } from '../common/text.js';
import { versionSchema } from './admin-categories.js';
import { adminProductImageSchema } from './admin-images.js';
import { stockSchema } from '../inventory/stock.js';
import { MAX_KOPIYKAS, moneySchema, photoCopySchema, variantAttributesSchema } from './catalog.js';
import {
  DEFAULT_LENGTH_MIN_QUANTITY,
  DEFAULT_LENGTH_QUANTITY_STEP,
  lengthQuantitySchema,
  measureSchema,
  MIN_OFF_STEP_MESSAGE,
  minFitsStep,
  STEPS_PER_METRE,
} from './measure.js';
import { uuidInputSchema } from '../common/ids.js';
import {
  adminProductDetailsSchema,
  colorFamiliesSchema,
  productDetailsInputSchema,
  swatchHexSchema,
  variantColorFields,
} from './details.js';

/** A variant's colour as staff set it (ADR 0033); both may be left out. */
const variantColorInput = {
  colorFamilies: colorFamiliesSchema.default([]),
  swatchHex: swatchHexSchema.nullable().default(null),
};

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
    amount: z.int().min(0).max(MAX_KOPIYKAS),
    currency: z.literal('UAH'),
  })
  .meta({ id: 'PriceInput' });

/**
 * A fabric's price per metre as staff enter it (ADR 0032). A multiple of 10 kopiykas, so the
 * stored price per 10 cm is whole and every line total is exact: nothing is ever rounded.
 */
export const pricePerMetreInputSchema = z
  .strictObject({
    amount: z
      .int()
      .min(0)
      .max(MAX_KOPIYKAS)
      .refine((amount) => amount % STEPS_PER_METRE === 0, {
        message: 'A price per metre is a multiple of 10 kopiykas',
      }),
    currency: z.literal('UAH'),
  })
  .meta({ id: 'PricePerMetreInput' });

/** What a fabric's 10×10 cm sample costs (ADR 0034): above zero, since no order is free. */
export const samplePriceInputSchema = z
  .strictObject({
    amount: z.int().min(1).max(MAX_KOPIYKAS),
    currency: z.literal('UAH'),
  })
  .meta({ id: 'SamplePriceInput' });

/**
 * A sale as staff enter it (#752): the price during it, per piece or per metre like the normal
 * one, and its first and last day in Kyiv. Both days are required, so every sale ends by itself.
 */
export const variantSaleInputSchema = z
  .strictObject({
    price: z.strictObject({
      amount: z.int().min(1).max(MAX_KOPIYKAS),
      currency: z.literal('UAH'),
    }),
    startsOn: z.iso.date(),
    endsOn: z.iso.date(),
  })
  .refine(({ startsOn, endsOn }) => startsOn <= endsOn, {
    path: ['endsOn'],
    message: 'A sale ends on the day it starts or later',
  })
  .meta({ id: 'VariantSaleInput' });

export type VariantSaleInput = z.infer<typeof variantSaleInputSchema>;

export const SALE_STATES = ['planned', 'active', 'ended'] as const;

export const variantSaleSchema = z
  .object({
    /** As stored: per piece, or per 10 cm of fabric, like the variant's own price. */
    price: moneySchema,
    /** `null` for pieces. */
    pricePerMetre: moneySchema.nullable(),
    startsOn: z.iso.date(),
    endsOn: z.iso.date(),
    /** By the day it is in Kyiv. */
    state: z.enum(SALE_STATES),
  })
  .meta({ id: 'VariantSale' });

export type VariantSale = z.infer<typeof variantSaleSchema>;

export const adminVariantSchema = z
  .object({
    id: z.uuid(),
    productId: z.uuid(),
    sku: skuSchema,
    /** As stored: per piece, or per 10 cm of fabric (ADR 0032). */
    price: moneySchema,
    measure: measureSchema,
    /** In the measure's quantities: pieces, or 10 cm steps (5 = 0.5 m). */
    minQuantity: z.int().min(1),
    quantityStep: z.int().min(1),
    /** Fabric's price per metre; `null` for pieces. */
    pricePerMetre: moneySchema.nullable(),
    /** The last sale staff entered, also a planned or an ended one; `price` is the normal price. */
    sale: variantSaleSchema.nullable(),
    attributes: variantAttributesSchema,
    ...variantColorFields,
    /** From the inventory module (#77). */
    stock: stockSchema,
    /** How many people want an email when it is back (#751). */
    waiting: z.int().min(0),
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
  /** For search engines (#630); `null`: made from the name and the description. */
  seoTitle: localizedTextSchema.nullable(),
  seoDescription: localizedTextSchema.nullable(),
  status: productStatusSchema,
  /** What a sample costs (ADR 0034); `null` when the product has none. */
  samplePrice: moneySchema.nullable(),
  version: versionSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
};

/** A product as staff see it, with its variants and images (in display order). */
export const adminProductSchema = z
  .object({
    ...adminProductFields,
    /** `null` when none are set (ADR 0033). */
    details: adminProductDetailsSchema.nullable(),
    variants: z.array(adminVariantSchema).min(1),
    images: z.array(adminProductImageSchema),
  })
  .meta({ id: 'AdminProduct' });

export type AdminProduct = z.infer<typeof adminProductSchema>;

/** A row in the staff product list. */
export const adminProductSummarySchema = z
  .object({
    ...adminProductFields,
    variantCount: z.int().min(1),
    /** Its first photo; `null` without photos. */
    imageUrl: httpUrlSchema.nullable(),
    /** Its smaller copies; empty without an image too. */
    imageCopies: z.array(photoCopySchema),
    /** What all its variants are sold by. */
    measure: measureSchema,
    /** Its variants' lowest and highest price, as staff enter it: per piece, or per metre. */
    price: z.object({ from: moneySchema, to: moneySchema }),
    stock: z.object({
      /** What can still be sold, all variants together: pieces, or 10 cm steps of fabric. */
      available: z.int().min(0),
      /** How many variants cannot be bought now: less is left than their smallest quantity. */
      soldOutVariants: z.int().min(0),
    }),
  })
  .meta({ id: 'AdminProductSummary' });

export type AdminProductSummary = z.infer<typeof adminProductSummarySchema>;

/**
 * `GET /admin/products`: newest first; `q` matches a name in any language or a SKU, `categoryId` a
 * category with every category below it (#454), `untranslated` the products without a name in that
 * language (#775).
 */
export const adminProductListQuerySchema = paginationQuerySchema.extend({
  categoryId: uuidInputSchema.optional(),
  status: productStatusSchema.optional(),
  q: z.string().trim().min(1).max(100).optional(),
  untranslated: z.enum(TRANSLATION_LOCALES).optional(),
});

export type AdminProductListQuery = z.infer<typeof adminProductListQuerySchema>;

export const adminProductListSchema = paginatedSchema(adminProductSummarySchema).meta({
  id: 'AdminProductList',
});

export type AdminProductList = z.infer<typeof adminProductListSchema>;

const minQuantityInput = lengthQuantitySchema.meta({
  description: 'In 10 cm steps (5 = 0.5 m); a multiple of `quantityStep`.',
});

/** A variant sold by the piece, as every variant was before fabric; `measure` may be left out. */
export const pieceVariantInputSchema = z
  .strictObject({
    measure: z.literal('piece').default('piece'),
    sku: skuSchema,
    price: priceInputSchema,
    sale: variantSaleInputSchema.nullable().default(null),
    attributes: variantAttributesSchema.default({}),
    ...variantColorInput,
  })
  .meta({ id: 'PieceVariantInput' });

/** A fabric variant sold by length, priced per metre; minimum and step in 10 cm steps. */
export const lengthVariantInputSchema = z
  .strictObject({
    measure: z.literal('length'),
    sku: skuSchema,
    pricePerMetre: pricePerMetreInputSchema,
    sale: variantSaleInputSchema.nullable().default(null),
    minQuantity: minQuantityInput.default(DEFAULT_LENGTH_MIN_QUANTITY),
    quantityStep: lengthQuantitySchema.default(DEFAULT_LENGTH_QUANTITY_STEP),
    attributes: variantAttributesSchema.default({}),
    ...variantColorInput,
  })
  .refine(({ minQuantity, quantityStep }) => minFitsStep(minQuantity, quantityStep), {
    path: ['minQuantity'],
    message: MIN_OFF_STEP_MESSAGE,
  })
  .meta({ id: 'LengthVariantInput' });

/**
 * A new variant. Two variants of a product may not have the same attributes, and all share one
 * measure (ADR 0032).
 */
export const variantInputSchema = z
  .discriminatedUnion('measure', [pieceVariantInputSchema, lengthVariantInputSchema])
  .meta({
    id: 'VariantInput',
    // No discriminator in the document: OpenAPI wants its field required and reads its values as
    // schema names, so the generated client would send `measure: "PieceVariantInput"` (#455).
    override: ({ jsonSchema }) => {
      delete jsonSchema.discriminator;
    },
  });

export type VariantInput = z.infer<typeof variantInputSchema>;

export const createProductRequestSchema = z
  .strictObject({
    categoryId: uuidInputSchema,
    name: localizedTextInputSchema,
    description: localizedLongTextInputSchema.nullable().default(null),
    seoTitle: localizedTextInputSchema.nullable().default(null),
    seoDescription: localizedSearchDescriptionInputSchema.nullable().default(null),
    /** Generated from the Ukrainian name when omitted. */
    slug: slugSchema.optional(),
    status: productStatusSchema.default('draft'),
    /** Width and density are for fabric only (ADR 0033). */
    details: productDetailsInputSchema.nullable().default(null),
    /** Fabric only (ADR 0034); `null`: no samples. */
    samplePrice: samplePriceInputSchema.nullable().default(null),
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
    /** `null` removes it, as for the one below. */
    seoTitle: localizedTextInputSchema.nullable().optional(),
    seoDescription: localizedSearchDescriptionInputSchema.nullable().optional(),
    slug: slugSchema.optional(),
    status: productStatusSchema.optional(),
    /** Replaces the details whole; `null` removes them. */
    details: productDetailsInputSchema.nullable().optional(),
    /** Fabric only; `null` stops offering samples. */
    samplePrice: samplePriceInputSchema.nullable().optional(),
  })
  .meta({ id: 'UpdateProductRequest' });

export type UpdateProductRequest = z.infer<typeof updateProductRequestSchema>;

export const updateVariantRequestSchema = z
  .strictObject({
    version: versionSchema,
    sku: skuSchema.optional(),
    /** Pieces only; fabric takes `pricePerMetre`. */
    price: priceInputSchema.optional(),
    /** Fabric only, like `minQuantity` and `quantityStep`. A variant's measure never changes. */
    pricePerMetre: pricePerMetreInputSchema.optional(),
    /** Replaces the sale whole; `null` ends it at once. */
    sale: variantSaleInputSchema.nullable().optional(),
    minQuantity: minQuantityInput.optional(),
    quantityStep: lengthQuantitySchema.optional(),
    attributes: variantAttributesSchema.optional(),
    colorFamilies: colorFamiliesSchema.optional(),
    /** `null` removes the shade. */
    swatchHex: swatchHexSchema.nullable().optional(),
  })
  // One sent without the other is checked against the stored variant by the API.
  .refine(
    ({ minQuantity, quantityStep }) =>
      minQuantity === undefined ||
      quantityStep === undefined ||
      minFitsStep(minQuantity, quantityStep),
    { path: ['minQuantity'], message: MIN_OFF_STEP_MESSAGE },
  )
  .meta({ id: 'UpdateVariantRequest' });

export type UpdateVariantRequest = z.infer<typeof updateVariantRequestSchema>;
