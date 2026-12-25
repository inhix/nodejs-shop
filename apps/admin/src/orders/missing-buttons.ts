import type { AdminOrder, OrderStatus } from '@shop/contracts';

type Facts = Pick<
  AdminOrder,
  'status' | 'paymentMethod' | 'payments' | 'refunds' | 'shipment' | 'delivery' | 'allowedActions'
>;

/** Orders staff may cancel as long as nothing below is in the way (ADR 0011). */
const CANCELLABLE: readonly OrderStatus[] = ['pending_payment', 'paid', 'confirmed', 'fulfilling'];

/** Whether the order's waybill is still in force: then no other can be made (#251). */
function hasLiveWaybill({ shipment }: Pick<Facts, 'shipment'>): boolean {
  return shipment !== null && shipment.status !== 'failed' && shipment.status !== 'cancelled';
}

/**
 * Why a button staff may look for is not on the page (#477 V15, V16). The API alone decides what is
 * allowed; this only puts its "no" into words, from what the order itself shows.
 */
export function missingButton(
  order: Facts,
): 'cancelWaybill' | 'cancelPayment' | 'recordTransfer' | undefined {
  const { status, paymentMethod, payments, refunds, allowedActions } = order;
  if (CANCELLABLE.includes(status) && !allowedActions.includes('cancel')) {
    if (hasLiveWaybill(order)) return 'cancelWaybill';
    if (payments.some((payment) => payment.method === 'card' && payment.status === 'processing')) {
      return 'cancelPayment';
    }
  }
  // A job prepares the transfer a moment after the return (ADR 0022).
  const prepared = refunds.some((refund) => refund.method === 'bank_transfer');
  if (status === 'refund_pending' && paymentMethod === 'cod' && !prepared) return 'recordTransfer';
  return undefined;
}

/** Why an order being packed has no button for a waybill, as the refusal's message key. */
export function missingWaybillButton(
  order: Facts,
): 'order_without_pickup_point' | 'shipping_not_configured' | undefined {
  if (order.status !== 'fulfilling' || order.allowedActions.includes('create_shipment')) {
    return undefined;
  }
  if (hasLiveWaybill(order)) return undefined;
  return order.delivery === null ? 'order_without_pickup_point' : 'shipping_not_configured';
}
