import { z } from 'zod';

import { lineKindSchema } from '../cart/cart.js';
import { moneySchema, variantAttributesSchema } from '../catalog/catalog.js';
import { measureSchema } from '../catalog/measure.js';
import { uuidInputSchema } from '../common/ids.js';
import { localeSchema } from '../common/localized-text.js';
import { paginatedSchema, paginationQuerySchema } from '../common/pagination.js';
import { orderStatusSchema, paymentMethodSchema } from './order-status.js';
import { secretTokenSchema } from '../common/tokens.js';
import { deliverySnapshotSchema } from '../shipping/shipping.js';

/**
 * The customer's view of their orders (#165): `/me/orders` for a signed-in customer, and
 * `/store/orders/{id}` with `X-Order-Token` for a guest. Items are as they were bought: later
 * catalog changes never show here. No staff details, no actor IDs.
 */

/** Request header carrying a guest order's token, as returned when the order was placed. */
export const ORDER_TOKEN_HEADER = 'x-order-token';

export const orderTokenHeaderSchema = z.object({
  [ORDER_TOKEN_HEADER]: secretTokenSchema.meta({
    description: 'The token returned with the order when it was placed.',
  }),
});

export const orderParamsSchema = z.strictObject({ id: uuidInputSchema });

export type OrderParams = z.infer<typeof orderParamsSchema>;

/** `?locale` for item names, which are kept in both languages. */
export const orderLocaleQuerySchema = z.strictObject({ locale: localeSchema.default('uk') });

export type OrderLocaleQuery = z.infer<typeof orderLocaleQuerySchema>;

export const orderListQuerySchema = paginationQuerySchema;

export type OrderListQuery = z.infer<typeof orderListQuerySchema>;

export const orderItemSchema = z
  .object({
    /** The variant itself, or a 10×10 cm sample of it (ADR 0034): one piece at its own price. */
    kind: lineKindSchema,
    variantId: z.uuid(),
    /** The product's name when bought, in the requested language. */
    name: z.string(),
    sku: z.string(),
    attributes: variantAttributesSchema,
    /** As bought: pieces, or 10 cm steps of fabric (ADR 0032). */
    measure: measureSchema,
    /** For one quantity, when bought. */
    unitPrice: moneySchema,
    /** Fabric's price per metre when bought; `null` for pieces. */
    pricePerMetre: moneySchema.nullable(),
    /** Pieces, or 10 cm steps of fabric (13 = 1.3 m). */
    quantity: z.int().min(1),
    lineTotal: moneySchema,
  })
  .meta({ id: 'OrderItem' });

/** One step of the order's history: which status it reached, and when. */
export const orderTimelineEntrySchema = z
  .object({ status: orderStatusSchema, at: z.iso.datetime({ offset: true }) })
  .meta({ id: 'OrderTimelineEntry' });

/**
 * Where the customer's payment stands (#295, Phase 3 review C2): the latest attempt only, never a
 * provider's own codes. `declined`: they may try again or switch to cash on delivery.
 * `refund_pending` and `refunded`: a cancelled order whose money was taken all the same (#430 P8).
 */
export const ORDER_PAYMENT_STATES = [
  'not_started',
  'in_progress',
  'declined',
  'paid',
  'cash_on_delivery',
  'refund_pending',
  'refunded',
] as const;

export type OrderPaymentState = (typeof ORDER_PAYMENT_STATES)[number];

export const orderPaymentSchema = z
  .object({ state: z.enum(ORDER_PAYMENT_STATES) })
  .meta({ id: 'OrderPayment' });

export const orderSchema = z
  .object({
    id: z.uuid(),
    /** Shown to customers, e.g. №100001. */
    number: z.int(),
    status: orderStatusSchema,
    paymentMethod: paymentMethodSchema,
    placedAt: z.iso.datetime({ offset: true }),
    /** Card orders waiting for payment: pay before this, or the order is cancelled. */
    paymentDueAt: z.iso.datetime({ offset: true }).nullable().meta({
      description:
        'Card orders waiting for payment only: after this the order is cancelled and its stock released. Null otherwise.',
    }),
    items: z.array(orderItemSchema).min(1),
    subtotal: moneySchema,
    discount: moneySchema,
    shipping: moneySchema,
    total: moneySchema,
    /** Where the parcel goes, as when the order was placed; null for orders from before #245. */
    delivery: deliverySnapshotSchema.nullable(),
    /** What the customer wrote at checkout (#705); null without a note. */
    customerNote: z.string().nullable(),
    /** The customer's payment, for the order page (#295). */
    payment: orderPaymentSchema,
    /** Oldest first; the first entry is the order being placed. */
    timeline: z.array(orderTimelineEntrySchema).min(1),
  })
  .meta({ id: 'Order' });

export type Order = z.infer<typeof orderSchema>;

export const orderSummarySchema = z
  .object({
    id: z.uuid(),
    number: z.int(),
    status: orderStatusSchema,
    paymentMethod: paymentMethodSchema,
    placedAt: z.iso.datetime({ offset: true }),
    total: moneySchema,
    /** Pieces across all lines, plus one for each fabric line (ADR 0032). */
    itemCount: z.int().min(1),
  })
  .meta({ id: 'OrderSummary' });

export type OrderSummary = z.infer<typeof orderSummarySchema>;

export const orderListSchema = paginatedSchema(orderSummarySchema).meta({ id: 'OrderList' });

export type OrderList = z.infer<typeof orderListSchema>;
