import type { ShopLocale as Locale, OrderSummary } from '@shop/contracts';
import { formatMoney } from '@shop/ui';
import { getTranslations } from 'next-intl/server';

import { orderTime } from '../checkout/order-page-rules';
import { Link } from '../i18n/navigation';

/** The customer's orders, newest first (#336): each opens its order page. */
export async function OrderList({
  orders,
  locale,
}: {
  orders: readonly OrderSummary[];
  locale: Locale;
}) {
  const t = await getTranslations({ locale, namespace: 'Order' });
  const tAccount = await getTranslations({ locale, namespace: 'Account' });
  return (
    <ul className="flex flex-col divide-y border-y border-t-foreground">
      {orders.map((order) => (
        <li key={order.id}>
          <Link
            href={`/orders/${order.id}`}
            className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-4 hover:bg-muted md:px-3"
          >
            <span className="font-semibold">{t('number', { number: order.number })}</span>
            <span className="font-bold tabular-nums">{formatMoney(order.total, locale)}</span>
            <span className="basis-full text-sm text-muted-foreground">
              {t(`status.${order.status}`)} · {orderTime(order.placedAt, locale)} ·{' '}
              {tAccount('itemCount', { count: order.itemCount })}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
