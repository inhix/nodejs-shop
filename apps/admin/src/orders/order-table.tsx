import type { AdminOrderSummary } from '@shop/contracts';
import { formatMoney } from '@shop/ui';
import Link from 'next/link';
import { useFormatter, useTranslations } from 'next-intl';

import { OrderStatusBadge } from './order-status-badge';

const HEADINGS = ['order', 'customer', 'city', 'items', 'total', 'payment', 'status'] as const;

/** The orders as a table, or as cards where a table does not fit (a phone). */
export function OrderTable({ orders }: { orders: readonly AdminOrderSummary[] }) {
  const t = useTranslations('Orders');
  const format = useFormatter();
  const placed = (order: AdminOrderSummary) =>
    format.dateTime(new Date(order.placedAt), {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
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
            <tr key={order.id} className="align-top hover:bg-muted">
              <th scope="row" className="py-3 pr-4 font-normal whitespace-nowrap">
                <OrderLink order={order} />
                <div className="text-muted-foreground">{placed(order)}</div>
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
                {formatMoney(order.total, 'uk')}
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
          <li key={order.id} className="flex flex-col gap-1 py-3 text-sm">
            <div className="flex items-baseline justify-between gap-3">
              <OrderLink order={order} />
              <span className="font-medium tabular-nums">{formatMoney(order.total, 'uk')}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
              <OrderStatusBadge status={order.status} />
              {t(`methods.${order.paymentMethod}`)}
            </div>
            <div>
              {name(order)} · <PhoneLink phone={order.customer.phone} />
            </div>
            <div className="text-muted-foreground">
              {placed(order)} · {order.city ?? t('noCity')} ·{' '}
              {t('itemCount', { count: order.itemCount })}
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

const NUMERIC: ReadonlySet<(typeof HEADINGS)[number]> = new Set(['items', 'total']);

function OrderLink({ order }: { order: AdminOrderSummary }) {
  return (
    <Link
      href={`/orders/${order.id}`}
      className="font-semibold text-primary underline-offset-4 hover:underline"
    >
      №{order.number}
    </Link>
  );
}

function PhoneLink({ phone }: { phone: string }) {
  return (
    <a
      href={`tel:${phone}`}
      className="whitespace-nowrap text-muted-foreground tabular-nums underline underline-offset-4 hover:text-foreground"
    >
      {phone}
    </a>
  );
}
