import type { AdminOrderList, AdminUser } from '@shop/contracts';
import type { Loaded } from '@shop/next-session/api-result';
import { Alert, AlertDescription } from '@shop/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { ordersHref } from '../orders/list-query';
import { OrderTable } from '../orders/order-table';

export const LATEST_ORDERS = 5;

interface UserOrdersProps {
  /** `null` for a deleted account: its orders cannot be found by email. */
  email: AdminUser['email'] | null;
  loaded: Loaded<AdminOrderList>;
}

/** The account's latest orders. The full list is found by email, so it may also have guest ones. */
export function UserOrders({ email, loaded }: UserOrdersProps) {
  const t = useTranslations('User');
  return (
    <section aria-labelledby="user-orders" className="flex flex-col gap-3">
      <h2 id="user-orders" className="text-lg font-semibold">
        {t('orders')}
      </h2>
      {!loaded.ok ? (
        <Alert variant="destructive">
          <AlertDescription>{t('ordersUnavailable')}</AlertDescription>
        </Alert>
      ) : loaded.data.items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('noOrders')}</p>
      ) : (
        <>
          <OrderTable orders={loaded.data.items} />
          {loaded.data.nextCursor !== null && email !== null && (
            <Link
              href={ordersHref({ view: 'all', q: email })}
              className="self-start text-sm text-primary underline underline-offset-4"
            >
              {t('allOrders')}
            </Link>
          )}
        </>
      )}
    </section>
  );
}
