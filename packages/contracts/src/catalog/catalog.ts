import { z } from 'zod';

import { localeSchema, slugSchema } from '../common/localized-text.js';
import { httpUrlSchema, lineTextSchema } from '../common/text.js';
import { compositionPartSchema, productDetailsSchema, variantColorFields } from './details.js';
import { measureSchema } from './measure.js';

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

/**
 * What staff wrote for search engines (#630), in the requested language only: `null` when it has
 * none, and the page then uses its name and description.
 */
const searchFields = {
  seoTitle: z.string().nullable(),
  seoDescription: z.string().nullable(),
};

/**
 * The languages it has a name in, Ukrainian first (#729). In the others customers read Ukrainian, so
 * search engines are not offered its page there.
 */
export const translatedInto = { languages: z.array(localeSchema) };

/** The language a description is in: Ukrainian where it has no translation, `null` without one. */
const descriptionIn = { descriptionLanguage: localeSchema.nullable() };

/** A category page: what the lists of categories leave out. */
export const categoryDetailSchema = categorySchema
  .extend({
    /** Shown under its products: paragraphs, no markup. */
    description: z.string().nullable(),
    ...descriptionIn,
    ...searchFields,
    ...translatedInto,
  })
  .meta({ id: 'CategoryDetail' });

/**
 * A smaller copy of a photo (ADR 0027), smallest first. A list of them is empty until the worker has
 * made them, and stays empty for a photo it cannot read: then show the original.
 */
export const photoCopySchema = z
  /** `width`: how wide a square the copy fills sharply, which is its shorter side. */
  .object({ width: z.int().min(1), url: httpUrlSchema })
  .meta({ id: 'PhotoCopy' });

export type PhotoCopy = z.infer<typeof photoCopySchema>;

export const productImageSchema = z
  .object({
    /** The original, as staff uploaded it. */
    url: httpUrlSchema,
    copies: z.array(photoCopySchema),
    /**
     * A copy of up to 2400 pixels, to look closely (#715); load it only then. Null until it is made,
     * and for a photo that has no more than its largest copy shows.
     */
    large: photoCopySchema.nullable(),
    alt: z.string().nullable(),
    variantId: z.uuid().nullable(),
  })
  .meta({ id: 'ProductImage' });

/** A sale that is on today (#752); the price beside it is already the lower one. */
export const productSaleSchema = z
  .object({
    /** The normal price, as customers read prices: per piece, or per metre of fabric. */
    oldPrice: moneySchema,
    /** How much lower, in whole percent, rounded down so that it never promises too much. */
    percent: z.int().min(0).max(100),
    /** The last day, in Kyiv. */
    endsOn: z.iso.date(),
  })
  .meta({ id: 'ProductSale' });

export type ProductSale = z.infer<typeof productSaleSchema>;

export const productVariantSchema = z
  .object({
    id: z.uuid(),
    sku: z.string(),
    /** For one quantity: a piece, or 10 cm of fabric (ADR 0032). */
    price: moneySchema,
    measure: measureSchema,
    /** In the measure's quantities: pieces, or 10 cm steps (5 = 0.5 m). */
    minQuantity: z.int().min(1),
    quantityStep: z.int().min(1),
    /** Fabric's price per metre, as customers read it; `null` for pieces. */
    pricePerMetre: moneySchema.nullable(),
    sale: productSaleSchema.nullable(),
    attributes: variantAttributesSchema,
    /** Colour families for the filter and the shade of its square (ADR 0033); `[]` and `null` if not set. */
    ...variantColorFields,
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
    /** All its variants share one measure (ADR 0032). */
    measure: measureSchema,
    /**
     * The lowest price among the product's variants in stock, or among all of them when it is sold
     * out (#432 Q9), as "від 1 250 грн": per piece, or per metre
     * for fabric.
     */
    priceFrom: moneySchema,
    /** Of the variant with that price. */
    sale: productSaleSchema.nullable(),
    image: productImageSchema.nullable(),
    /** At least one variant can be ordered now. */
    inStock: z.boolean(),
    /** "100% бавовна · 220 см" (ADR 0033): largest share first; `[]` and `null` when not set. */
    composition: z.array(compositionPartSchema),
    widthCm: z.int().nullable(),
    /** The variants' colour shades, in their order, each once: the card's colour squares. */
    swatches: z.array(z.string()),
    ...translatedInto,
  })
  .meta({ id: 'ProductSummary' });

/** A product page. */
export const productDetailSchema = z
  .object({
    id: z.uuid(),
    slug: slugSchema,
    name: z.string(),
    description: z.string().nullable(),
    ...descriptionIn,
    ...searchFields,
    ...translatedInto,
    category: categorySchema,
    /** Composition, width, density, pattern and care (ADR 0033); `null` when none are set. */
    details: productDetailsSchema.nullable(),
    /** What a 10×10 cm sample of any colour costs (ADR 0034); `null`: no samples. */
    samplePrice: moneySchema.nullable(),
    variants: z.array(productVariantSchema).min(1),
    images: z.array(productImageSchema),
  })
  .meta({ id: 'ProductDetail' });

export type Category = z.infer<typeof categorySchema>;
export type CategoryDetail = z.infer<typeof categoryDetailSchema>;
export type ProductImage = z.infer<typeof productImageSchema>;
export type ProductVariant = z.infer<typeof productVariantSchema>;
export type ProductSummary = z.infer<typeof productSummarySchema>;
export type ProductDetail = z.infer<typeof productDetailSchema>;
