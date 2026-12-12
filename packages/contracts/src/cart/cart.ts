import { z } from 'zod';

import { moneySchema, productImageSchema, variantAttributesSchema } from '../catalog/catalog.js';
import { uuidInputSchema } from '../common/ids.js';
import { slugSchema } from '../common/localized-text.js';
import { secretTokenSchema } from '../common/tokens.js';

/**
 * The caller's cart (#159), under `/store/cart`. A signed-in customer's cart follows their
 * session; a guest's is found by the token in `X-Cart-Token`. No cart ID is ever exposed.
 * Prices are always the catalog's current ones; the cart reserves no stock (checkout does).
 */

/** Most of one variant in one cart. */
export const MAX_CART_LINE_QUANTITY = 99;
/** Most different variants in one cart. */
export const MAX_CART_LINES = 50;

/** Request header carrying a guest's cart token, as the Next.js server keeps it. */
export const CART_TOKEN_HEADER = 'x-cart-token';

const quantitySchema = z.int().min(1).max(MAX_CART_LINE_QUANTITY);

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
 * - `unavailable`: no longer on sale. Kept for the customer to remove; not in the subtotal.
 */
export const CART_LINE_STATUSES = ['ok', 'insufficient_stock', 'unavailable'] as const;

export const cartLineStatusSchema = z.enum(CART_LINE_STATUSES).meta({ id: 'CartLineStatus' });

export type CartLineStatus = z.infer<typeof cartLineStatusSchema>;

export const cartLineSchema = z
  .object({
    variantId: z.uuid(),
    productId: z.uuid(),
    productSlug: slugSchema,
    /** The product's name, in the request's language. */
    name: z.string(),
    sku: z.string(),
    attributes: variantAttributesSchema,
    /** The variant's own picture if it has one, otherwise the product's first. */
    image: productImageSchema.nullable(),
    quantity: z.int().min(1),
    /** The catalog's current price, never one remembered by the cart. */
    unitPrice: moneySchema,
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
