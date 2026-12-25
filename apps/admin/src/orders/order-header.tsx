import type { AdminOrder } from '@shop/contracts';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { OrderStatusBadge } from './order-status-badge';
import { useOrderTime } from './use-order-time';

/** Which order this is, where it stands and whether it is paid. */
export function OrderHeader({ order, backTo }: { order: AdminOrder; backTo: string }) {
  const t = useTranslations('Order');
  const orders = useTranslations('Orders');
  const time = useOrderTime();
  return (
    <header className="flex flex-col gap-2">
      <Link href={backTo} className="text-sm text-primary underline-offset-4 hover:underline">
        {t('backToList')}
      </Link>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{t('title', { number: String(order.number) })}</h1>
        <OrderStatusBadge status={order.status} />
      </div>
      <p className="text-sm text-muted-foreground">
        {time(order.placedAt)} · {orders(`methods.${order.paymentMethod}`)}
        {/* For cash on delivery the state only repeats the method. */}
        {order.payment.state !== 'cash_on_delivery' &&
          ` · ${t(`paymentState.${order.payment.state}`)}`}
      </p>
      {order.paymentDueAt !== null && (
        <p className="text-sm">{t('payBefore', { time: time(order.paymentDueAt) })}</p>
      )}
    </header>
  );
}
