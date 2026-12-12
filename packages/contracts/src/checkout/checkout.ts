import { z } from 'zod';

import { moneySchema } from '../catalog/catalog.js';
import { localeSchema } from '../common/localized-text.js';
import { lineTextSchema } from '../common/text.js';
import { orderStatusSchema, paymentMethodSchema } from '../orders/order-status.js';
import { emailSchema } from '../users/users.js';

/**
 * Checkout (#167): `POST /store/checkout` turns the caller's cart into an order. Prices,
 * totals and stock are decided by the server; the request carries only how to pay and who
 * the customer is.
 */

/** Required on checkout: a repeat with the same key returns the first order (Stripe-style). */
export const IDEMPOTENCY_KEY_HEADER = 'idempotency-key';

export const idempotencyKeyHeaderSchema = z.object({
  [IDEMPOTENCY_KEY_HEADER]: z.string().meta({
    description:
      'A new random value (e.g. a UUID) per checkout attempt; send the same one again to retry safely. 8–128 characters: letters, digits, `-` and `_`.',
  }),
});

/** The header's format, checked by the API. */
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

export const checkoutRequestSchema = z
  .strictObject({
    paymentMethod: paymentMethodSchema,
    customer: z.strictObject({
      name: lineTextSchema(100),
      email: emailSchema,
      /** As the customer typed it; the API normalizes it to +380… and accepts Ukrainian numbers only. */
      phone: z.string().trim().min(1).max(40),
    }),
    /** The language of the order's emails and pages. */
    locale: localeSchema.default('uk'),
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
    accessToken: z.string().optional(),
  })
  .meta({ id: 'PlacedOrder' });

export type PlacedOrderResponse = z.infer<typeof placedOrderSchema>;
