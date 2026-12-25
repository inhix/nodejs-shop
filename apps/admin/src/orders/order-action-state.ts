import type { AdminOrderAction } from '@shop/contracts';

/** The actions with a button on the order page. The waybill's two are in its own section. */
export const ORDER_PAGE_ACTIONS = [
  'start_fulfilment',
  'cancel',
  'close_parcel',
  'return',
  'late_return',
  'refund_by_transfer',
  'record_refund',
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
  'provider_unavailable',
  'forbidden',
  'unavailable',
] as const;

export type OrderActionRefusal = (typeof REFUSALS)[number] | 'generic';

export function refusalOf(code: string): OrderActionRefusal {
  return REFUSALS.find((known) => known === code) ?? 'generic';
}

/** What the last action came to: message keys, translated by the form. */
export interface OrderActionState {
  readonly action?: OrderPageAction;
  /** `record_refund`: which refund. */
  readonly refundId?: string;
  readonly result?: 'done' | OrderActionRefusal;
  /** The reason or number was refused; nothing was sent. */
  readonly invalid?: boolean;
  /** What was typed, to refill the form after a refusal. */
  readonly typed?: string;
}
