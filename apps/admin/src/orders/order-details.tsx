import type { AdminOrder } from '@shop/contracts';

import { OrderCustomer, OrderDelivery } from './order-customer';
import { OrderHeader } from './order-header';
import { OrderHistory } from './order-history';
import { OrderItems } from './order-items';
import { OrderMoney } from './order-money';
import { OrderProblemList } from './order-problem-list';
import { OrderWaybill } from './order-waybill';

/**
 * An order for the staff member handling it (#421): what is wrong first, then what to pack, for
 * whom, its parcel, its money and its history.
 */
export function OrderDetails({ order }: { order: AdminOrder }) {
  return (
    <div className="flex flex-col gap-8">
      <OrderHeader order={order} />
      <OrderProblemList order={order} />
      <div className="grid gap-8 lg:grid-cols-[2fr_1fr]">
        <OrderItems order={order} />
        <div className="flex flex-col gap-8">
          <OrderCustomer order={order} />
          <OrderDelivery delivery={order.delivery} />
          <OrderWaybill shipment={order.shipment} />
        </div>
      </div>
      <OrderMoney order={order} />
      <OrderHistory timeline={order.timeline} />
    </div>
  );
}
