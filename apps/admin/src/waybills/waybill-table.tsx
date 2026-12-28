import type { AdminOrderSummary } from '@shop/contracts';
import { formatMoney } from '@shop/ui';
import { useLocale, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

import { OrderLink } from '../orders/order-link';
import { PhoneLink } from '../orders/phone-link';
import { useOrderTime } from '../orders/use-order-time';
import { WHOLE_ROW } from '../staff/whole-row';

const HEADINGS = ['order', 'customer', 'city', 'total', 'waybill'] as const;

interface WaybillTableProps {
  orders: readonly AdminOrderSummary[];
  /** A checkbox for the order, where some can be chosen; nothing for those that cannot. */
  choice?: (order: AdminOrderSummary) => ReactNode;
}

/** A table, or cards where a table does not fit (a phone). */
export function WaybillTable({ orders, choice }: WaybillTableProps) {
  const t = useTranslations('Waybills');
  const locale = useLocale();
  const tOrders = useTranslations('Orders');
  const time = useOrderTime();
  const name = ({ customer }: AdminOrderSummary) => `${customer.lastName} ${customer.firstName}`;
  return (
    <>
      <table className="hidden w-full text-left text-sm lg:table">
        <caption className="sr-only">{t('title')}</caption>
        <thead className="border-b border-foreground text-muted-foreground">
          <tr>
            {choice !== undefined && (
              <th scope="col" className="py-2 pr-4 font-medium">
                {t('columns.print')}
              </th>
            )}
            {HEADINGS.map((heading) => (
              <th
                key={heading}
                scope="col"
                className={`py-2 pr-4 font-medium ${heading === 'total' ? 'text-right' : ''}`}
              >
                {t(`columns.${heading}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y">
          {orders.map((order) => (
            <tr key={order.id} className={`align-top ${WHOLE_ROW.row}`}>
              {choice !== undefined && (
                <td className="py-3 pr-4">
                  <div className={WHOLE_ROW.above}>{choice(order)}</div>
                </td>
              )}
              <th scope="row" className="py-3 pr-4 font-normal whitespace-nowrap">
                <OrderLink order={order} wholeRow />
                <div className="text-muted-foreground">{time(order.placedAt)}</div>
              </th>
              <td className="py-3 pr-4">
                {name(order)}
                <div>
                  <PhoneLink phone={order.customer.phone} />
                </div>
              </td>
              <td className="py-3 pr-4">{order.city ?? tOrders('noCity')}</td>
              <td className="py-3 pr-4 text-right whitespace-nowrap tabular-nums">
                <span className="font-medium">{formatMoney(order.total, locale)}</span>
                <div className="text-muted-foreground">
                  {tOrders(`methods.${order.paymentMethod}`)}
                </div>
              </td>
              <td className="py-3 pr-4">
                <OrderWaybillState shipment={order.shipment} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <ul className="flex flex-col divide-y border-y lg:hidden">
        {orders.map((order) => (
          <li key={order.id} className={`flex flex-col gap-1 py-3 text-sm ${WHOLE_ROW.row}`}>
            <div className="flex items-baseline justify-between gap-3">
              <span className="flex items-center gap-3">
                {choice !== undefined && (
                  <span className={`flex empty:hidden ${WHOLE_ROW.above}`}>{choice(order)}</span>
                )}
                <OrderLink order={order} wholeRow />
              </span>
              <span className="font-medium tabular-nums">{formatMoney(order.total, locale)}</span>
            </div>
            <OrderWaybillState shipment={order.shipment} />
            <div>
              {name(order)} · <PhoneLink phone={order.customer.phone} />
            </div>
            <div className="text-muted-foreground">
              {order.city ?? tOrders('noCity')} · {tOrders(`methods.${order.paymentMethod}`)}
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

/** The latest waybill's number and state, and Nova Poshta's own words once it has the parcel. */
function OrderWaybillState({ shipment }: Pick<AdminOrderSummary, 'shipment'>) {
  const t = useTranslations('Waybills');
  const tWaybill = useTranslations('OrderWaybill');
  if (shipment === null || shipment.status === 'cancelled') {
    return <span className="text-muted-foreground">{t('noWaybill')}</span>;
  }
  return (
    <div>
      <span className="font-medium">{tWaybill(`status.${shipment.status}`)}</span>
      {shipment.waybillNumber !== null && (
        <div className="tabular-nums">{t('number', { number: shipment.waybillNumber })}</div>
      )}
      {shipment.carrierStatus !== null && (
        <div className="text-muted-foreground">{shipment.carrierStatus}</div>
      )}
    </div>
  );
}
