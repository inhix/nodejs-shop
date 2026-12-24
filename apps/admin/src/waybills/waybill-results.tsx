import type { AdminOrderList, AdminOrderSummary } from '@shop/contracts';
import type { Loaded } from '@shop/next-session/api-result';
import { Alert, AlertDescription, formatMoney } from '@shop/ui';
import { useTranslations } from 'next-intl';

import { OrderLink } from '../orders/order-link';
import { PhoneLink } from '../orders/phone-link';
import { useOrderTime } from '../orders/use-order-time';
import { ListPages } from '../staff/list-pages';
import { WHOLE_ROW } from '../staff/whole-row';
import { BulkForm } from './bulk-form';
import { waybillsHref } from './waybills-view';
import type { WaybillsView } from './waybills-view';

interface WaybillResultsProps {
  view: WaybillsView;
  loaded: Loaded<AdminOrderList>;
}

/** The orders of one list with their waybills, or why there are none. */
export function WaybillResults({ view, loaded }: WaybillResultsProps) {
  const t = useTranslations('Waybills');
  if (!loaded.ok) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{t('unavailable')}</AlertDescription>
      </Alert>
    );
  }
  const { items, nextCursor } = loaded.data;
  const empty = view.cursor === undefined ? t(`empty.${view.view}`) : t('noMore');
  return (
    <>
      {view.view === 'none' ? (
        <BulkForm key={view.cursor} orders={items} empty={empty} />
      ) : items.length === 0 ? (
        <p className="py-8 text-muted-foreground">{empty}</p>
      ) : (
        <WaybillTable orders={items} />
      )}
      <ListPages
        first={view.cursor === undefined ? undefined : waybillsHref({ view: view.view })}
        next={
          nextCursor === null ? undefined : waybillsHref({ view: view.view, cursor: nextCursor })
        }
      />
    </>
  );
}

const HEADINGS = ['order', 'customer', 'city', 'total', 'waybill'] as const;

/** A table, or cards where a table does not fit (a phone). */
function WaybillTable({ orders }: { orders: readonly AdminOrderSummary[] }) {
  const t = useTranslations('Waybills');
  const tOrders = useTranslations('Orders');
  const time = useOrderTime();
  const name = ({ customer }: AdminOrderSummary) => `${customer.lastName} ${customer.firstName}`;
  return (
    <>
      <table className="hidden w-full text-left text-sm lg:table">
        <caption className="sr-only">{t('title')}</caption>
        <thead className="border-b border-foreground text-muted-foreground">
          <tr>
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
                <span className="font-medium">{formatMoney(order.total, 'uk')}</span>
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
              <OrderLink order={order} wholeRow />
              <span className="font-medium tabular-nums">{formatMoney(order.total, 'uk')}</span>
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
