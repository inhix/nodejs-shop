import { orderProblems } from '@shop/contracts';
import type { AdminOrder, WaybillPrintFormat } from '@shop/contracts';

import { OrderActionForms } from './order-action-forms';
import { OrderCustomer, OrderDelivery } from './order-customer';
import { OrderCustomerNote } from './order-customer-note';
import { OrderHeader } from './order-header';
import { OrderHints } from './order-hints';
import { OrderHistory } from './order-history';
import { OrderItems } from './order-items';
import { OrderMoney } from './order-money';
import { OrderProblemList } from './order-problem-list';
import { OrderStaffNotes } from './order-staff-notes';
import { OrderWaybill } from './order-waybill';

interface OrderDetailsProps {
  order: AdminOrder;
  /** The list the order was opened from. */
  backTo: string;
  /** What this browser printed last (#440). */
  printFormat: WaybillPrintFormat;
  /** The staff member looking at it; null when the API could not say. */
  staffId: string | null;
}

/**
 * An order for the staff member handling it (#421): what is wrong, what the customer asked for,
 * what colleagues noted and what can be done first, then what to pack, for whom, its parcel, its money and its history.
 */
export function OrderDetails({ order, backTo, printFormat, staffId }: OrderDetailsProps) {
  const returned = orderProblems(order).includes('refunded_outside');
  return (
    <div className="flex flex-col gap-8">
      <OrderHeader order={order} backTo={backTo} />
      <OrderProblemList order={order} />
      <OrderCustomerNote note={order.customerNote} />
      <OrderStaffNotes orderId={order.id} notes={order.staffNotes} staffId={staffId} />
      <OrderActionForms
        orderId={order.id}
        number={order.number}
        allowed={order.allowedActions}
        method={order.paymentMethod}
        money={returned ? 'returned' : order.payment.state === 'paid' ? 'held' : 'none'}
        refunds={order.refunds}
        receipts={order.receipts}
      />
      <OrderHints order={order} />
      <div className="grid gap-8 lg:grid-cols-[2fr_1fr]">
        <OrderItems order={order} />
        <div className="flex flex-col gap-8">
          <OrderCustomer order={order} />
          <OrderDelivery order={order} />
          <OrderWaybill order={order} printFormat={printFormat} />
        </div>
      </div>
      <OrderMoney order={order} />
      <OrderHistory timeline={order.timeline} />
    </div>
  );
}
