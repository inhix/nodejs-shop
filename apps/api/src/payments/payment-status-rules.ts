import type { PaymentStatus } from '@shop/contracts';

/**
 * The status changes a payment may make (ADR 0019), from each status to the others. Writing the
 * same status again is always allowed (a later report of the same state).
 *
 * - An open attempt (`created`, `processing`) can end any way, and `created` can also succeed
 *   at once (a COD payment collected, a webhook that skips `processing`).
 * - A finished attempt (`failed`, `expired`) only comes back as `succeeded`: money taken after
 *   all (#185 J4, #149).
 * - `succeeded` is final; money goes back as a refund, never as a status change.
 *
 * The database refuses every other change, whatever writes it (trigger in migration 0051);
 * `payment-status-rules.int.spec.ts` tries every pair against this table, so the two cannot
 * drift. A change here needs a new migration replacing the trigger's list.
 */
export const PAYMENT_STATUS_TRANSITIONS: Readonly<Record<PaymentStatus, readonly PaymentStatus[]>> =
  {
    created: ['processing', 'succeeded', 'failed', 'expired'],
    processing: ['succeeded', 'failed', 'expired'],
    failed: ['succeeded'],
    expired: ['succeeded'],
    succeeded: [],
  };

export function canChangePaymentStatus(from: PaymentStatus, to: PaymentStatus): boolean {
  return from === to || PAYMENT_STATUS_TRANSITIONS[from].includes(to);
}

/** The trigger's list: `from:to` for every allowed change, in table order. */
export function paymentStatusTransitionKeys(): string[] {
  return Object.entries(PAYMENT_STATUS_TRANSITIONS).flatMap(([from, targets]) =>
    targets.map((to) => `${from}:${to}`),
  );
}
