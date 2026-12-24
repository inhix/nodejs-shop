import type { OrderStatus } from '@shop/contracts';
import { Badge } from '@shop/ui';
import { useTranslations } from 'next-intl';

import { NEEDS_ACTION } from './list-query';

/** An order's status in staff's words; filled when the order waits for staff. */
export function OrderStatusBadge({ status }: { status: OrderStatus }) {
  const t = useTranslations('OrderStatus');
  return (
    <Badge variant={NEEDS_ACTION.includes(status) ? 'secondary' : 'outline'}>{t(status)}</Badge>
  );
}
