import type { AdminOrder, AdminOrderAction } from '@shop/contracts';

/** The actions with a button on the order page. The waybill's two are in its own section. */
export const ORDER_PAGE_ACTIONS = [
  'start_fulfilment',
  'cancel',
  'close_parcel',
  'return',
  'late_return',
  'refund_by_transfer',
  'record_refund',
  'record_receipt',
] as const satisfies readonly AdminOrderAction[];

export type OrderPageAction = (typeof ORDER_PAGE_ACTIONS)[number];

/** The API's refusals staff can do something about; any other is `generic`. */
const REFUSALS = [
  'order_not_fulfillable',
  'order_not_cancellable',
  'payment_in_progress',
  'shipment_exists',
  'order_not_returnable',
  'parcel_not_closable',
  'return_period_ended',
  'order_not_completed',
  'refund_not_refused',
  'refund_not_recordable',
  'refund_recorded_differently',
  'receipt_not_recordable',
  'receipt_recorded_differently',
  'fiscal_code_taken',
  // This app's own: somebody was first, and the reason typed now is not kept (#477 V23).
  'cancelled_before',
  'returned_before',
  'provider_unavailable',
  'forbidden',
  'unavailable',
] as const;

export type OrderActionRefusal = (typeof REFUSALS)[number] | 'generic';

export function refusalOf(code: string): OrderActionRefusal {
  return REFUSALS.find((known) => known === code) ?? 'generic';
}

/** The step an action adds to the order's history, and what to say when another reason is there. */
const BEFORE = {
  cancel: { event: 'cancel_requested', refusal: 'cancelled_before' },
  return: { event: 'return_received', refusal: 'returned_before' },
} as const;

/**
 * The API answers a repeat like the first time, so an answer lost on the way does no harm. When
 * the order was already cancelled or returned for another reason, that reason stays: say so.
 */
export function keptReason(
  action: OrderPageAction,
  reason: string,
  timeline: AdminOrder['timeline'],
): 'done' | OrderActionRefusal {
  if (action !== 'cancel' && action !== 'return') return 'done';
  const { event, refusal } = BEFORE[action];
  const kept = timeline.some(
    (step) => step.event === event && step.actorType === 'staff' && step.note === reason,
  );
  return kept ? 'done' : refusal;
}

/** What the last action came to: message keys, translated by the form. */
export interface OrderActionState {
  readonly action?: OrderPageAction;
  /** `record_refund`: which refund. */
  readonly refundId?: string;
  /** `record_receipt`: which receipt. */
  readonly receiptId?: string;
  readonly result?: 'done' | OrderActionRefusal;
  /** The reason or number was refused; nothing was sent. */
  readonly invalid?: boolean;
  /** What was typed, to refill the form after a refusal. */
  readonly typed?: string;
}
