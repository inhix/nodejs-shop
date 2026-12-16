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

/** The money is back with the customer: the return receipt (4i) consumes it. */
export const refundSucceeded = defineEvent('refund.succeeded', refundPayloadSchema);
