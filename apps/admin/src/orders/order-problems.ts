import type { AdminOrder, OrderStatus } from '@shop/contracts';

/** What can be wrong with an order, most urgent first. */
export const ORDER_PROBLEMS = [
  'refunded_outside',
  'refund_failed',
  'excess_refund_failed',
  'waybill_lost',
  'waybill_needs_check',
  'waybill_failed',
  'excess_payment',
  'receipt_failed',
  'cod_blocked',
] as const;

export type OrderProblem = (typeof ORDER_PROBLEMS)[number];

type Facts = Pick<
  AdminOrder,
  'status' | 'payments' | 'refunds' | 'receipts' | 'shipment' | 'codBlocked'
>;

/** The goods are still with the shop, or could be. */
const BEFORE_SHIPPING: readonly OrderStatus[] = ['paid', 'confirmed', 'fulfilling'];
/** Nobody waits for the parcel any more. */
const CLOSED: readonly OrderStatus[] = ['completed', 'cancelled', 'refunded', 'returned'];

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
    refund_failed: [...refused].some((id) => !excess.has(id)),
    // Apart from an order's own refund: the shop never tries this one again.
    excess_refund_failed: [...refused].some((id) => excess.has(id)),
    waybill_lost: shipment?.status === 'lost' && !CLOSED.includes(status),
    waybill_needs_check: shipment?.status === 'needs_check',
    waybill_failed: shipment?.status === 'failed' && status === 'fulfilling',
    // A refused refund of it is said above; saying both would only repeat it.
    excess_payment: [...excess].some((id) => !returned.has(id) && !refused.has(id)),
    receipt_failed: receipts.some((receipt) => receipt.status === 'failed'),
    cod_blocked: order.codBlocked,
  };
  return ORDER_PROBLEMS.filter((problem) => found[problem]);
}
