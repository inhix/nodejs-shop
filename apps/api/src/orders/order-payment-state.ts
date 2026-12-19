/**
 * Where a card order waiting for payment stands (#295, Phase 3 review C2). Orders cannot read
 * payments' tables (docs/architecture.md), so it asks through this interface; the payments module
 * provides it. Paid and cash-on-delivery orders are told apart by their own status.
 */
export interface PendingPaymentStates {
  stateOf(orderId: string): Promise<'not_started' | 'in_progress' | 'declined'>;
}

/** Injection token for `PendingPaymentStates`. */
export const PENDING_PAYMENT_STATES = Symbol('PENDING_PAYMENT_STATES');
