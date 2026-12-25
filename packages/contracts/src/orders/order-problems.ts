import { WAYBILL_DELAYED_MINUTES } from '../shipping/shipping.js';
import type { AdminOrder } from './admin-orders.js';
import type { OrderStatus } from './order-status.js';

/**
 * What can be wrong with an order, most urgent first. Shared, so the order's page and the staff's
 * helper (ADR 0038) never say different things about it.
 */
export const ORDER_PROBLEMS = [
  'refunded_outside',
  'refund_failed',
  'waybill_lost',
  'parcel_untracked',
  'waybill_needs_check',
  'waybill_failed',
  'waybill_delayed',
  'waybill_of_cancelled',
  'excess_payment',
  'receipt_failed',
  'cod_blocked',
] as const;

export type OrderProblem = (typeof ORDER_PROBLEMS)[number];

type Facts = Pick<
  AdminOrder,
  'status' | 'payments' | 'refunds' | 'receipts' | 'shipment' | 'codBlocked' | 'allowedActions'
>;

/** The goods are still with the shop, or could be. */
const BEFORE_SHIPPING: readonly OrderStatus[] = ['paid', 'confirmed', 'fulfilling'];
/** The order will not be sent, so its waybill must go. */
const CANCELLED: readonly OrderStatus[] = ['cancelled', 'refund_pending', 'refunded'];
/** Nobody waits for the parcel, or for its money, any more. */
export const CLOSED_ORDER_STATUSES: readonly OrderStatus[] = [
  'completed',
  'cancelled',
  'refunded',
  'returned',
];

/**
 * What a person has to look at (docs/runbooks/money-problems.md). Only what is still wrong: a
 * refund that worked on a later try, or an excess payment already given back, is not listed.
 */
export function orderProblems(order: Facts): OrderProblem[] {
  const { status, payments, refunds, receipts, shipment } = order;
  const excess = new Set(
    payments
      .filter((payment) => payment.excessReason !== null && payment.status === 'succeeded')
      .map((payment) => payment.id),
  );
  const live = new Set(refunds.filter((r) => r.status !== 'failed').map((r) => r.paymentId));
  const returned = new Set(refunds.filter((r) => r.status === 'succeeded').map((r) => r.paymentId));
  // A payment has at most one refund that is not failed, so a failed one with no other is final.
  const refused = new Set(
    refunds
      .filter((refund) => refund.status === 'failed' && !live.has(refund.paymentId))
      .map((refund) => refund.paymentId),
  );
  const found: Record<OrderProblem, boolean> = {
    refunded_outside:
      BEFORE_SHIPPING.includes(status) &&
      refunds.some((refund) => refund.reason === 'manual' && !excess.has(refund.paymentId)),
    refund_failed: refused.size > 0,
    // Once its order is being refunded, staff have dealt with it.
    waybill_lost:
      shipment?.status === 'lost' &&
      status !== 'refund_pending' &&
      !CLOSED_ORDER_STATUSES.includes(status),
    // The API lets staff close a parcel only when it is lost or no longer tracked.
    parcel_untracked: shipment?.status !== 'lost' && order.allowedActions.includes('close_parcel'),
    waybill_needs_check: shipment?.status === 'needs_check',
    waybill_failed: shipment?.status === 'failed' && status === 'fulfilling',
    waybill_delayed:
      (shipment?.status === 'queued' || shipment?.status === 'creating') &&
      status === 'fulfilling' &&
      Date.parse(shipment.createdAt) < Date.now() - WAYBILL_DELAYED_MINUTES * 60_000,
    waybill_of_cancelled:
      (shipment?.status === 'created' ||
        shipment?.status === 'in_transit' ||
        shipment?.status === 'arrived') &&
      CANCELLED.includes(status),
    // A refused refund of it is said above; saying both would only repeat it.
    excess_payment: [...excess].some((id) => !returned.has(id) && !refused.has(id)),
    // A parcel nobody collected needs no receipt: nothing was paid.
    receipt_failed: receipts.some(
      (receipt) =>
        receipt.status === 'failed' &&
        (receipt.recordable || !CLOSED_ORDER_STATUSES.includes(status)),
    ),
    cod_blocked: order.codBlocked,
  };
  return ORDER_PROBLEMS.filter((problem) => found[problem]);
}
