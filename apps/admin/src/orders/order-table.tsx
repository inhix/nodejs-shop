import type { AdminOrderSummary } from '@shop/contracts';
import { formatMoney } from '@shop/ui';
import { useLocale, useTranslations } from 'next-intl';

import { WHOLE_ROW } from '../staff/whole-row';
import { OrderLink } from './order-link';
import { OrderStatusBadge } from './order-status-badge';
import { PhoneLink } from './phone-link';
import { useOrderTime } from './use-order-time';

const HEADINGS = ['order', 'customer', 'city', 'items', 'total', 'payment', 'status'] as const;

interface OrderTableProps {
  orders: readonly AdminOrderSummary[];
  /** This list's address, when an order's page should lead back to it. */
  list?: string;
}

/** The orders as a table, or as cards where a table does not fit (a phone). */
export function OrderTable({ orders, list }: OrderTableProps) {
  const t = useTranslations('Orders');
  const locale = useLocale();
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
                className={`py-2 pr-4 font-medium ${NUMERIC.has(heading) ? 'text-right' : ''}`}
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
                <OrderLink order={order} list={list} wholeRow />
                <div className="text-muted-foreground">{time(order.placedAt)}</div>
                <NoteMark order={order} />
              </th>
              <td className="py-3 pr-4">
                {name(order)}
                <div>
                  <PhoneLink phone={order.customer.phone} />
                </div>
              </td>
              <td className="py-3 pr-4">{order.city ?? t('noCity')}</td>
              <td className="py-3 pr-4 text-right tabular-nums">{order.itemCount}</td>
              <td className="py-3 pr-4 text-right font-medium whitespace-nowrap tabular-nums">
                {formatMoney(order.total, locale)}
              </td>
              <td className="py-3 pr-4">{t(`methods.${order.paymentMethod}`)}</td>
              <td className="py-3 pr-4">
                <OrderStatusBadge status={order.status} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <ul className="flex flex-col divide-y border-y lg:hidden">
        {orders.map((order) => (
          <li key={order.id} className={`flex flex-col gap-1 py-3 text-sm ${WHOLE_ROW.row}`}>
            <div className="flex items-baseline justify-between gap-3">
              <OrderLink order={order} list={list} wholeRow />
              <span className="font-medium tabular-nums">{formatMoney(order.total, locale)}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
              <OrderStatusBadge status={order.status} />
              {t(`methods.${order.paymentMethod}`)}
            </div>
            <div>
              {name(order)} · <PhoneLink phone={order.customer.phone} />
            </div>
            <div className="text-muted-foreground">
              {time(order.placedAt)} · {order.city ?? t('noCity')} ·{' '}
              {t('itemCount', { count: order.itemCount })}
            </div>
            <NoteMark order={order} />
          </li>
        ))}
      </ul>
    </>
  );
}

/** The customer wrote something, to read before packing, or a colleague did (#705). */
function NoteMark({ order }: { order: AdminOrderSummary }) {
  const t = useTranslations('Orders');
  return (
    <>
      {order.hasCustomerNote && <div className="font-medium">{t('hasCustomerNote')}</div>}
      {order.hasStaffNote && <div className="text-muted-foreground">{t('hasStaffNote')}</div>}
    </>
  );
}

const NUMERIC: ReadonlySet<(typeof HEADINGS)[number]> = new Set(['items', 'total']);
