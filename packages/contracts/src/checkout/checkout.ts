import { z } from 'zod';

import { MAX_KOPIYKAS, moneySchema } from '../catalog/catalog.js';
import { localeSchema } from '../common/localized-text.js';
import { lineTextSchema, longTextSchema } from '../common/text.js';
import { orderStatusSchema, paymentMethodSchema } from '../orders/order-status.js';
import { emailSchema } from '../users/users.js';
import { idempotencyKeySchema } from '../common/tokens.js';
import { discountCodeTextSchema } from './discount-codes.js';

/**
 * Checkout (#167): `POST /store/checkout` turns the caller's cart into an order. Prices,
 * totals and stock are decided by the server; the request carries how to pay, who the customer
 * is, where the parcel goes, and the total the customer was shown (#245).
 */

/**
 * One part of the recipient's name. Nova Poshta refuses a parcel the recipient pays for unless
 * the names are in Cyrillic (ADR 0020), so the API accepts Ukrainian letters, apostrophe, hyphen
 * and space only; anything else is refused with `cyrillic_required`.
 */
export function namePartSchema(description: string) {
  return lineTextSchema(50).meta({
    description: `${description} In Ukrainian letters (apostrophe, hyphen and space allowed), as on the recipient's ID: Nova Poshta checks it at pickup.`,
  });
}

/** Required on checkout: a repeat with the same key returns the first order (Stripe-style). */
export const IDEMPOTENCY_KEY_HEADER = 'idempotency-key';

export const idempotencyKeyHeaderSchema = z.object({
  [IDEMPOTENCY_KEY_HEADER]: idempotencyKeySchema.meta({
    description:
      'A new random value (e.g. a UUID) per checkout attempt; send the same one again to retry safely. 8–128 characters: letters, digits, `-` and `_`.',
  }),
});

/** The customer's note on an order (#705). */
export const MAX_CUSTOMER_NOTE_LENGTH = 500;

export const checkoutRequestSchema = z
  .strictObject({
    paymentMethod: paymentMethodSchema,
    customer: z.strictObject({
      lastName: namePartSchema('Surname.'),
      firstName: namePartSchema('Given name.'),
      paternalName: namePartSchema('Paternal name (по батькові), optional.').optional(),
      email: emailSchema,
      /** As the customer typed it; the API normalizes it to +380… and accepts Ukrainian mobile numbers only (#232). */
      phone: z.string().trim().min(1).max(40),
    }),
    /** The language of the order's emails and pages. */
    locale: localeSchema.default('uk'),
    /** An active pickup point from `GET /store/delivery/points`; cash on delivery: a branch. */
    delivery: z.strictObject({ pickupPointId: z.uuid() }),
    /** What the customer asks for, e.g. "one uncut piece" (#705). Changes nothing else in the order. */
    customerNote: longTextSchema(MAX_CUSTOMER_NOTE_LENGTH).optional(),
    /** A discount code (#293): one per order; the shown total must include its discount. */
    discountCode: discountCodeTextSchema.optional(),
    /**
     * The total the customer was shown. Never used to price the order: if the server's total
     * differs, checkout answers 409 `price_changed` with the current one (#245).
     */
    expectedTotal: z
      .strictObject({
        amount: z.int().min(0).max(MAX_KOPIYKAS),
        currency: z.string().regex(/^[A-Z]{3}$/),
      })
      .meta({ description: 'The total the customer was shown, in minor units.' }),
  })
  .meta({ id: 'CheckoutRequest' });

export type CheckoutRequest = z.infer<typeof checkoutRequestSchema>;

export const placedOrderSchema = z
  .object({
    orderId: z.uuid(),
    /** Shown to the customer, e.g. №100001. */
    number: z.int(),
    status: orderStatusSchema,
    paymentMethod: paymentMethodSchema,
    total: moneySchema,
    /**
     * Guest orders only: opens `/store/orders/{id}` (send it as `X-Order-Token`). A repeated
     * checkout returns the same token (#182 H3); one more than a day later answers without it,
     * and the token from the first answer keeps working (#198 L3, L12).
     */
    accessToken: z.string().optional().meta({
      description:
        'Guest orders only: opens the order (send it as `X-Order-Token`). Keep it: it is not shown again, except to a repeat of the same checkout within a day.',
    }),
  })
  .meta({ id: 'PlacedOrder' });

export type PlacedOrderResponse = z.infer<typeof placedOrderSchema>;
