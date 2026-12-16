import { z } from 'zod';

import { moneySchema } from '../catalog/catalog.js';
import { IDEMPOTENCY_KEY_HEADER } from '../checkout/checkout.js';
import { httpUrlSchema } from '../common/text.js';
import { idempotencyKeySchema } from '../common/tokens.js';

/**
 * Payments (ADR 0019, #169). A card order is paid through an attempt: the customer picks a
 * provider, the API creates the provider's invoice and answers with how to reach its payment
 * page. A failed attempt is never retried for the customer: they start another.
 */

/** The providers a customer can pay a card order with (#149, decision 8: their choice). */
export const CARD_PAYMENT_PROVIDERS = ['monobank', 'liqpay'] as const;

export const cardPaymentProviderSchema = z
  .enum(CARD_PAYMENT_PROVIDERS)
  .meta({ id: 'CardPaymentProvider' });

export type CardPaymentProvider = z.infer<typeof cardPaymentProviderSchema>;

/** Who collects the money: a card provider, or Nova Poshta for cash on delivery. */
export const PAYMENT_PROVIDERS = [...CARD_PAYMENT_PROVIDERS, 'nova_poshta'] as const;

export type PaymentProvider = (typeof PAYMENT_PROVIDERS)[number];

/** ADR 0019: provider statuses map onto these. */
export const PAYMENT_STATUSES = [
  'created',
  'processing',
  'succeeded',
  'failed',
  'expired',
] as const;

export const paymentStatusSchema = z.enum(PAYMENT_STATUSES).meta({ id: 'PaymentStatus' });

export type PaymentStatus = z.infer<typeof paymentStatusSchema>;

/** ADR 0019: why a succeeded payment's money has to go back. */
export const EXCESS_REASONS = ['duplicate', 'order_not_payable'] as const;

/** `POST /store/orders/{id}/payments`. */
export const createPaymentRequestSchema = z
  .strictObject({ provider: cardPaymentProviderSchema })
  .meta({ id: 'CreatePaymentRequest' });

export type CreatePaymentRequest = z.infer<typeof createPaymentRequestSchema>;

/**
 * The payment route's own `Idempotency-Key` (#185, J7): unlike checkout, a repeat after a failure
 * does not try again; it answers that failure. A new try needs a new key.
 */
export const paymentIdempotencyKeyHeaderSchema = z.object({
  [IDEMPOTENCY_KEY_HEADER]: idempotencyKeySchema.meta({
    description:
      'A new random value (e.g. a UUID) per payment attempt. Sending it again returns that attempt as it is now, including its failure; to try again after a failure, send a new value. 8–128 characters: letters, digits, `-` and `_`.',
  }),
});

/**
 * How the storefront takes the customer to the provider's payment page: a redirect (monobank)
 * or a form the browser posts (LiqPay, whose checkout takes `data` and `signature`).
 */
export const paymentActionSchema = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('redirect'), url: httpUrlSchema }),
    z.object({
      kind: z.literal('form'),
      action: httpUrlSchema,
      fields: z.record(z.string(), z.string()),
    }),
  ])
  .meta({ id: 'PaymentAction' });

export type PaymentAction = z.infer<typeof paymentActionSchema>;

export const paymentAttemptSchema = z
  .object({
    paymentId: z.uuid(),
    provider: cardPaymentProviderSchema,
    status: paymentStatusSchema,
    amount: moneySchema,
    /** The payment page stops accepting payment at this time. */
    expiresAt: z.iso.datetime({ offset: true }).meta({
      description:
        'When the payment page stops taking payment: 5 minutes before the order’s own deadline.',
    }),
    action: paymentActionSchema,
  })
  .meta({ id: 'PaymentAttempt' });

export type PaymentAttempt = z.infer<typeof paymentAttemptSchema>;

/**
 * Refunds (ADR 0022, #255). Why money goes back: the order was cancelled or returned (`order`),
 * it was paid twice or after cancelling (`excess`), or someone refunded it in the provider's
 * cabinet (`manual`, recorded when we see it).
 */
export const REFUND_REASONS = ['order', 'excess', 'manual'] as const;

/** How: through the card provider, or by bank transfer for a COD order (recorded by staff). */
export const REFUND_METHODS = ['provider', 'bank_transfer'] as const;

/** `processing` while the provider has not confirmed (LiqPay may take days). */
export const REFUND_STATUSES = ['pending', 'processing', 'succeeded', 'failed'] as const;

export type RefundReason = (typeof REFUND_REASONS)[number];
export type RefundMethod = (typeof REFUND_METHODS)[number];
export type RefundStatus = (typeof REFUND_STATUSES)[number];
