import { ORDER_ACTORS } from '@shop/contracts';
import type { OrderStatus, PaymentMethod } from '@shop/contracts';

/**
 * The order state machine from docs/adr/0011-order-state-machine.md. It is the only code that
 * decides an order's next status; nothing else writes `orders.status`.
 *
 * It is pure: it sees only the order and the event. Guards that need another module's data
 * are preconditions the calling service checks before applying the event:
 *
 * | Event                 | Checked by the caller                                         |
 * | --------------------- | ------------------------------------------------------------- |
 * | order placed          | stock reserved; for COD, the COD limits pass                  |
 * | `switched_to_cod`     | no payment attempt in progress or succeeded; COD limits pass  |
 * | `cancel_requested`    | from `pending_payment`: no payment in progress or succeeded   |
 * | `reservation_expired` | the reservation is still unpaid (`payment_due_at` passed)     |
 * | `parcel_accepted`     | a shipment exists for the order                               |
 * | `parcel_returned`     | the parcel is back with us, or staff may close it (#433 R2)   |
 * | `return_period_ended` | the return period since delivery has passed                   |
 * | `return_received`     | the goods arrived, within the return period                   |
 * | `refund_completed`    | the full amount is refunded                                   |
 */

/** Who triggers an event (the list lives in the contracts, which show it to staff). */
export const ACTORS = ORDER_ACTORS;

export type Actor = (typeof ACTORS)[number];

export const ORDER_EVENT_TYPES = [
  'payment_succeeded',
  'switched_to_cod',
  'fulfilment_started',
  'parcel_accepted',
  'parcel_delivered',
  'return_period_ended',
  'reservation_expired',
  'cancel_requested',
  'parcel_returned',
  'return_received',
  'refund_completed',
] as const;

export type OrderEventType = (typeof ORDER_EVENT_TYPES)[number];

/** `payment_succeeded` carries the paid amount, checked against the order's total. */
export type OrderEvent =
  | {
      readonly type: 'payment_succeeded';
      readonly actor: Actor;
      readonly amount: number;
      readonly currency: string;
    }
  | { readonly type: Exclude<OrderEventType, 'payment_succeeded'>; readonly actor: Actor };

/** What the machine needs to know about an order. */
export interface OrderState {
  readonly status: OrderStatus;
  readonly paymentMethod: PaymentMethod;
  /** Minor units (kopiykas). */
  readonly totalAmount: number;
  readonly currency: string;
}

export interface Transition {
  readonly from: OrderStatus;
  readonly event: OrderEventType;
  readonly to: OrderStatus;
  readonly actors: readonly Actor[];
  /** Set when the row applies to one payment method only. */
  readonly paymentMethod?: PaymentMethod;
}

/** ADR 0011's transition table. A test checks that the ADR and this table agree. */
export const TRANSITIONS: readonly Transition[] = [
  // Main flow
  { from: 'pending_payment', event: 'payment_succeeded', to: 'paid', actors: ['system'] },
  { from: 'pending_payment', event: 'switched_to_cod', to: 'confirmed', actors: ['customer'] },
  { from: 'paid', event: 'fulfilment_started', to: 'fulfilling', actors: ['staff'] },
  { from: 'confirmed', event: 'fulfilment_started', to: 'fulfilling', actors: ['staff'] },
  { from: 'fulfilling', event: 'parcel_accepted', to: 'shipped', actors: ['system', 'staff'] },
  { from: 'shipped', event: 'parcel_delivered', to: 'delivered', actors: ['system'] },
  { from: 'delivered', event: 'return_period_ended', to: 'completed', actors: ['system'] },
  // Cancellations and uncollected COD parcels
  { from: 'pending_payment', event: 'reservation_expired', to: 'cancelled', actors: ['system'] },
  {
    from: 'pending_payment',
    event: 'cancel_requested',
    to: 'cancelled',
    actors: ['customer', 'staff'],
  },
  { from: 'confirmed', event: 'cancel_requested', to: 'cancelled', actors: ['customer', 'staff'] },
  {
    from: 'fulfilling',
    event: 'cancel_requested',
    to: 'cancelled',
    actors: ['staff'],
    paymentMethod: 'cod',
  },
  {
    from: 'shipped',
    event: 'parcel_returned',
    to: 'returned',
    actors: ['system', 'staff'],
    paymentMethod: 'cod',
  },
  // Refunds: every path to `refunded` goes through `refund_pending`
  { from: 'paid', event: 'cancel_requested', to: 'refund_pending', actors: ['customer', 'staff'] },
  {
    from: 'fulfilling',
    event: 'cancel_requested',
    to: 'refund_pending',
    actors: ['staff'],
    paymentMethod: 'card',
  },
  {
    from: 'shipped',
    event: 'parcel_returned',
    to: 'refund_pending',
    actors: ['system', 'staff'],
    paymentMethod: 'card',
  },
  { from: 'delivered', event: 'return_received', to: 'refund_pending', actors: ['staff'] },
  { from: 'refund_pending', event: 'refund_completed', to: 'refunded', actors: ['system'] },
];

export type TransitionError =
  /** The event is not valid in this status, for example a late payment on a cancelled order. */
  | { readonly kind: 'not_allowed'; readonly status: OrderStatus; readonly event: OrderEventType }
  /** The event is valid here, but not from this actor. */
  | {
      readonly kind: 'forbidden_actor';
      readonly status: OrderStatus;
      readonly event: OrderEventType;
      readonly actor: Actor;
    }
  /** The event is valid here, but a guard the machine checks itself failed. */
  | {
      readonly kind: 'guard_failed';
      readonly status: OrderStatus;
      readonly event: OrderEventType;
      readonly reason: 'cod_only' | 'card_only' | 'amount_mismatch';
    };

/**
 * A rejected transition is a normal outcome (a duplicate webhook, a stale admin page), so it is
 * returned, not thrown, and the caller has to handle it.
 */
export type TransitionResult =
  | { readonly ok: true; readonly from: OrderStatus; readonly to: OrderStatus }
  | { readonly ok: false; readonly error: TransitionError };

/**
 * Statuses only one payment method can reach (a test derives them from `TRANSITIONS`). The
 * database refuses an order in any other combination (#113, D3).
 */
export const CARD_ONLY_STATUSES = ['pending_payment', 'paid'] as const satisfies OrderStatus[];
export const COD_ONLY_STATUSES = ['confirmed', 'returned'] as const satisfies OrderStatus[];

/** The status a new order starts in; ADR 0011's "(new)" rows. */
export function initialStatus(paymentMethod: PaymentMethod): 'pending_payment' | 'confirmed' {
  return paymentMethod === 'card' ? 'pending_payment' : 'confirmed';
}

/**
 * The status `event` moves `order` to, or why it cannot. For `switched_to_cod` the caller also
 * sets the order's payment method to `cod` and clears `payment_due_at`, in the same update: the
 * database refuses a payment deadline on a COD order (#113, D3).
 */
export function transition(order: OrderState, event: OrderEvent): TransitionResult {
  const { status } = order;
  const candidates = TRANSITIONS.filter(
    (rule) => rule.from === status && rule.event === event.type,
  );
  if (candidates.length === 0) {
    return { ok: false, error: { kind: 'not_allowed', status, event: event.type } };
  }

  const rule = candidates.find(
    (candidate) =>
      candidate.paymentMethod === undefined || candidate.paymentMethod === order.paymentMethod,
  );
  if (rule === undefined) {
    // The event exists here for the other payment method only.
    const reason = order.paymentMethod === 'card' ? 'cod_only' : 'card_only';
    return { ok: false, error: { kind: 'guard_failed', status, event: event.type, reason } };
  }

  if (!rule.actors.includes(event.actor)) {
    return {
      ok: false,
      error: { kind: 'forbidden_actor', status, event: event.type, actor: event.actor },
    };
  }

  if (
    event.type === 'payment_succeeded' &&
    (event.amount !== order.totalAmount || event.currency !== order.currency)
  ) {
    return {
      ok: false,
      error: { kind: 'guard_failed', status, event: event.type, reason: 'amount_mismatch' },
    };
  }

  return { ok: true, from: status, to: rule.to };
}

/** The events staff trigger with a button on the order. */
export type StaffOrderEvent =
  'fulfilment_started' | 'cancel_requested' | 'parcel_returned' | 'return_received';

/** Whether staff may trigger `event` in the order's status (#415): the same table as `transition`. */
export function staffMay(order: OrderState, event: StaffOrderEvent): boolean {
  return transition(order, { type: event, actor: 'staff' }).ok;
}
