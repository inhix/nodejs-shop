import { z } from 'zod';

import { moneySchema, productImageSchema, variantAttributesSchema } from '../catalog/catalog.js';
import type { Money } from '../catalog/catalog.js';
import { MAX_LENGTH_QUANTITY, measureSchema } from '../catalog/measure.js';
import type { Measure } from '../catalog/measure.js';
import { uuidInputSchema } from '../common/ids.js';
import { slugSchema } from '../common/localized-text.js';
import { secretTokenSchema } from '../common/tokens.js';

/**
 * The caller's cart (#159), under `/store/cart`. A signed-in customer's cart follows their
 * session; a guest's is found by the token in `X-Cart-Token`. No cart ID is ever exposed.
 * Prices are always the catalog's current ones; the cart reserves no stock (checkout does).
 */

/** Most pieces of one variant in one cart. Fabric: `MAX_LENGTH_QUANTITY` (100 m, ADR 0032). */
export const MAX_CART_LINE_QUANTITY = 99;
/** Most different variants in one cart. */
export const MAX_CART_LINES = 50;

/**
 * What a line holds (ADR 0034): the variant itself, or a 10×10 cm sample of it. A cart may have
 * both of one variant. A sample line is always one piece, at the product's sample price.
 */
export const LINE_KINDS = ['product', 'sample'] as const;

export const lineKindSchema = z.enum(LINE_KINDS).meta({ id: 'LineKind' });

export type LineKind = z.infer<typeof lineKindSchema>;

/** Most samples in one cart, one per variant (colour). They do not count as `MAX_CART_LINES`. */
export const MAX_CART_SAMPLES = 10;

/** Request header carrying a guest's cart token, as the Next.js server keeps it. */
export const CART_TOKEN_HEADER = 'x-cart-token';

/** How a variant may be counted in a line (ADR 0032). */
export interface QuantityRule {
  readonly measure: Measure;
  readonly minQuantity: number;
  readonly quantityStep: number;
}

/** Most of one variant in one cart line: 99 pieces, or 100 m of fabric. */
export function maxLineQuantity(measure: Measure): number {
  return measure === 'length' ? MAX_LENGTH_QUANTITY : MAX_CART_LINE_QUANTITY;
}

/**
 * Whether a line may hold this quantity of the variant: at least its minimum, the minimum plus a
 * whole number of steps, and within the line limit. Pieces (minimum 1, step 1): 1 to 99.
 */
export function quantityFits(rule: QuantityRule, quantity: number): boolean {
  return (
    Number.isInteger(quantity) &&
    quantity >= rule.minQuantity &&
    quantity <= maxLineQuantity(rule.measure) &&
    (quantity - rule.minQuantity) % rule.quantityStep === 0
  );
}

/**
 * A line's total: the price for one quantity (a piece, or 10 cm of fabric) times the quantity.
 * Exact in kopiykas (ADR 0032); the API's cart and the product page's preview both use it.
 */
export function lineTotal(unitPrice: Money, quantity: number): Money {
  return { amount: unitPrice.amount * quantity, currency: unitPrice.currency };
}

/** Pieces, or 10 cm steps of fabric; the API checks the variant's own minimum, step and limit. */
const quantitySchema = z.int().min(1).max(MAX_LENGTH_QUANTITY);

/** `POST /store/cart/items`: adds to the line if the variant is already in the cart. */
export const addCartItemRequestSchema = z
  .strictObject({ variantId: uuidInputSchema, quantity: quantitySchema })
  .meta({ id: 'AddCartItemRequest' });

export type AddCartItemRequest = z.infer<typeof addCartItemRequestSchema>;

/** `PATCH /store/cart/items/{variantId}`: sets the line's quantity. Remove with DELETE. */
export const updateCartItemRequestSchema = z
  .strictObject({ quantity: quantitySchema })
  .meta({ id: 'UpdateCartItemRequest' });

export type UpdateCartItemRequest = z.infer<typeof updateCartItemRequestSchema>;

/** `POST /store/cart/samples`: one sample of the variant; adding it again changes nothing. */
export const addCartSampleRequestSchema = z
  .strictObject({ variantId: uuidInputSchema })
  .meta({ id: 'AddCartSampleRequest' });

export type AddCartSampleRequest = z.infer<typeof addCartSampleRequestSchema>;

/** The variant whose product line (`/items`) or sample line (`/samples`) is meant. */
export const cartItemParamsSchema = z.strictObject({ variantId: uuidInputSchema });

export type CartItemParams = z.infer<typeof cartItemParamsSchema>;

/** The guest token header; the API treats a malformed one as absent (a new cart is made). */
export const cartTokenHeaderSchema = z.object({
  [CART_TOKEN_HEADER]: secretTokenSchema.optional().meta({
    description: 'A guest cart token from an earlier `cartToken`. Ignored for signed-in customers.',
  }),
});

/**
 * - `ok`: can be ordered as it is;
 * - `insufficient_stock`: fewer are available now than the quantity (customers never see stock
 *   counts, #80);
 * - `unavailable`: no longer on sale, or its samples no longer are. Kept for the customer to remove; not in the subtotal;
 * - `invalid_quantity`: the quantity no longer fits the variant's minimum or step (staff changed
 *   them, or a merge added two lengths): the customer changes it (ADR 0032).
 */
export const CART_LINE_STATUSES = [
  'ok',
  'insufficient_stock',
  'unavailable',
  'invalid_quantity',
] as const;

export const cartLineStatusSchema = z.enum(CART_LINE_STATUSES).meta({ id: 'CartLineStatus' });

export type CartLineStatus = z.infer<typeof cartLineStatusSchema>;

export const cartLineSchema = z
  .object({
    /** With `variantId`, what identifies the line. */
    kind: lineKindSchema,
    variantId: z.uuid(),
    productId: z.uuid(),
    productSlug: slugSchema,
    /** The product's name, in the request's language. */
    name: z.string(),
    sku: z.string(),
    attributes: variantAttributesSchema,
    /** The variant's own picture if it has one, otherwise the product's first. */
    image: productImageSchema.nullable(),
    /** Pieces, or 10 cm steps of fabric (13 = 1.3 m). */
    quantity: z.int().min(1),
    measure: measureSchema,
    minQuantity: z.int().min(1),
    quantityStep: z.int().min(1),
    /** The catalog's current price for one quantity, never one remembered by the cart. */
    unitPrice: moneySchema,
    /** Fabric's current price per metre, as customers read it; `null` for pieces. */
    pricePerMetre: moneySchema.nullable(),
    lineTotal: moneySchema,
    status: cartLineStatusSchema,
  })
  .meta({ id: 'CartLine' });

export type CartLine = z.infer<typeof cartLineSchema>;

export const cartSchema = z
  .object({
    /** Oldest first. */
    lines: z.array(cartLineSchema),
    /** The `ok` lines only: what could be ordered as the cart stands. */
    subtotal: moneySchema,
    /**
     * Set only in the response that created a guest cart, and never again: the Next.js server
     * keeps it in an httpOnly cookie and sends it back as `X-Cart-Token`.
     */
    cartToken: z.string().optional().meta({
      description:
        'Only when this request created a guest cart: send it as `X-Cart-Token` from now on. Keep it: it is not shown again.',
    }),
  })
  .meta({ id: 'Cart' });

export type Cart = z.infer<typeof cartSchema>;
