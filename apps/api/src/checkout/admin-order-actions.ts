import { ADMIN_ORDER_ACTIONS } from '@shop/contracts';
import type { AdminOrder, AdminOrderAction } from '@shop/contracts';

import { staffMay } from '../orders/order-state-machine.js';
import type { OrderState } from '../orders/order-state-machine.js';
import { deliveryChangeable } from '../orders/orders.service.js';
import { isReceiptRecordable } from '../fiscalization/hand-receipts.service.js';
import type { OrderReceipt } from '../fiscalization/fiscal-receipts.reader.js';
import { isAttemptInProgress } from '../payments/payments.service.js';
import { isRecordable, isReturnableLate, refusedRefund } from '../payments/refunds.service.js';
import type { OrderRefund } from '../payments/refunds.service.js';
import type { ShipmentOptions } from '../shipping/shipments.service.js';

/** The parts of an order its staff actions depend on. */
export interface ActionFacts {
  readonly order: OrderState;
  readonly payments: AdminOrder['payments'];
  readonly refunds: readonly OrderRefund[];
  readonly receipts: readonly OrderReceipt[];
  readonly shipment: ShipmentOptions;
}

/**
 * The staff actions the API would accept right now (#415). It decides nothing itself: each rule is
 * the check the action makes, from the module that owns it. A test compares the list with what
 * every route does, in every order status.
 */
export function allowedActions(facts: ActionFacts): AdminOrderAction[] {
  const { order, payments, refunds, receipts, shipment } = facts;
  const allowed: Record<AdminOrderAction, boolean> = {
    start_fulfilment: staffMay(order, 'fulfilment_started'),
    change_delivery: !shipment.live && deliveryChangeable(order.status),
    cancel:
      staffMay(order, 'cancel_requested') &&
      !shipment.live &&
      !payments.some((payment) => isAttemptInProgress(payment)),
    close_parcel: shipment.close && staffMay(order, 'parcel_returned'),
    return: staffMay(order, 'return_received'),
    late_return: order.status === 'completed' && isReturnableLate(payments, refunds),
    refund_by_transfer: refusedRefund(refunds) !== undefined,
    record_refund: refunds.some((refund) => isRecordable(refund)),
    record_receipt: receipts.some((receipt) => receiptRecordable(receipt, payments)),
    create_shipment: shipment.create,
    delete_shipment: shipment.delete,
  };
  return ADMIN_ORDER_ACTIONS.filter((action) => allowed[action]);
}

/** Whether staff may record this receipt of the order as issued by hand (#433 R3). */
export function receiptRecordable(
  receipt: OrderReceipt,
  payments: AdminOrder['payments'],
): boolean {
  return isReceiptRecordable(
    receipt,
    payments.some((payment) => payment.id === receipt.paymentId && payment.status === 'succeeded'),
  );
}

/** An order as staff see it, as the state machine needs it. */
export function orderState(
  order: Pick<AdminOrder, 'status' | 'paymentMethod' | 'total'>,
): OrderState {
  return {
    status: order.status,
    paymentMethod: order.paymentMethod,
    totalAmount: order.total.amount,
    currency: order.total.currency,
  };
}
