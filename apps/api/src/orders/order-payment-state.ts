/**
 * What an order's own status cannot say about its payment (#295, Phase 3 review C2). Orders cannot
 * read payments' tables (docs/architecture.md), so it asks through this interface; the payments
 * module provides it. Paid and cash-on-delivery orders are told apart by their own status.
 */
export interface PendingPaymentStates {
  /** A card order waiting for payment: its latest attempt. */
  stateOf(orderId: string): Promise<'not_started' | 'in_progress' | 'declined'>;
  /** A cancelled order: whether money taken for it went back; `null` when none was taken. */
  returnedMoney(orderId: string): Promise<'refund_pending' | 'refunded' | null>;
}

/** Injection token for `PendingPaymentStates`. */
export const PENDING_PAYMENT_STATES = Symbol('PENDING_PAYMENT_STATES');
