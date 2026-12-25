import { EXCESS_REASONS, PAYMENT_PROVIDERS, REFUND_REASONS } from '@shop/contracts';
import { z } from 'zod';

import { defineEvent } from '../platform/outbox/outbox-event.js';

/**
 * The payments module's domain events (#171). IDs and facts only (#157); consumers come with
 * Phase 4: emails on success or failure, staff alerts and the automatic refund on excess.
 */
const payloadSchema = z
  .object({
    paymentId: z.uuid(),
    orderId: z.uuid(),
    provider: z.enum(PAYMENT_PROVIDERS),
    /** `payment.excess` only: why the money has to go back (ADR 0019). */
    excessReason: z.enum(EXCESS_REASONS).nullable(),
    /**
     * `payment.failed` only: why, as stored in `failure_reason`, so consumers can tell a declined
     * card from a retired attempt or a provider outage (#185 J12). Null otherwise.
     */
    failureReason: z.string().max(200).nullable(),
  })
  .strict();

export type PaymentEventPayload = z.infer<typeof payloadSchema>;

/** The provider took the money and the order is paid. */
export const paymentSucceeded = defineEvent('payment.succeeded', payloadSchema);

/** The attempt failed; the order still waits for payment (ADR 0011: no transition). */
export const paymentFailed = defineEvent('payment.failed', payloadSchema);

/** The attempt's page closed unpaid (monobank tells us only through reconciliation). */
export const paymentExpired = defineEvent('payment.expired', payloadSchema);

/** The provider took money the order could not use: it has to go back (ADR 0019). */
export const paymentExcess = defineEvent('payment.excess', payloadSchema);

/**
 * A part of a payment, or another sum than was paid, went back in the provider's cabinet (#472
 * T13). The shop records full refunds only, so staff have to sort it out: this is told once per
 * part.
 */
export const paymentPartlyRefunded = defineEvent(
  'payment.partly_refunded',
  payloadSchema.pick({ paymentId: true, orderId: true, provider: true }),
);

export type PaymentPartlyRefundedPayload = z.infer<typeof paymentPartlyRefunded.schema>;

/** Refunds (ADR 0022, #255): IDs and facts only, like the payment events. */
const refundPayloadSchema = z
  .object({
    refundId: z.uuid(),
    orderId: z.uuid(),
    paymentId: z.uuid(),
    reason: z.enum(REFUND_REASONS),
  })
  .strict();

export type RefundEventPayload = z.infer<typeof refundPayloadSchema>;

/** A card refund to send to the provider: the `payments.refund` job does. */
export const refundRequested = defineEvent('refund.requested', refundPayloadSchema);

/** The provider refused a refund for good; the money is still with the shop (#265). */
export const refundFailed = defineEvent('refund.failed', refundPayloadSchema);

/**
 * The money went back to the card although staff were to return it by bank transfer (#484 X3).
 * `refundId` is the transfer's refund; `transfer` says whether staff had recorded it already.
 */
export const refundReturnedToCard = defineEvent(
  'refund.returned_to_card',
  refundPayloadSchema.extend({ transfer: z.enum(['waiting', 'recorded']) }).strict(),
);

export type RefundReturnedToCardPayload = z.infer<typeof refundReturnedToCard.schema>;

/**
 * LiqPay pays a refund out of the shop's next payments, so the customer has nothing yet (#472 T6).
 * Written once when that is known, and once more (`overdue`) when 14 days brought no confirmation.
 */
export const refundWaitingForIncome = defineEvent(
  'refund.waiting_for_income',
  refundPayloadSchema.extend({ overdue: z.boolean() }).strict(),
);

export type RefundWaitingForIncomePayload = z.infer<typeof refundWaitingForIncome.schema>;

/** The money is back with the customer: the return receipt (4i) consumes it. */
export const refundSucceeded = defineEvent('refund.succeeded', refundPayloadSchema);

/**
 * The daily payout check found differences (#297): one event per provider and day, with at most
 * 50 differences listed (`total` counts them all). Payment IDs and order numbers only.
 */
export const payoutMismatch = defineEvent(
  'payment.payout_mismatch',
  z
    .object({
      provider: z.enum(PAYMENT_PROVIDERS),
      /** The Kyiv calendar day checked, `YYYY-MM-DD`. */
      day: z.iso.date(),
      total: z.int().min(1),
      mismatches: z
        .array(
          z
            .object({
              kind: z.enum(['missing_here', 'missing_there', 'amount']),
              paymentId: z.string().max(100),
              orderNumber: z.int().nullable(),
              providerAmount: z.int().nullable(),
              ourAmount: z.int().nullable(),
            })
            .strict(),
        )
        .max(50),
    })
    .strict(),
);

export type PayoutMismatchPayload = z.infer<typeof payoutMismatch.schema>;
