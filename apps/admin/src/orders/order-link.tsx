import type { AdminOrderSummary } from '@shop/contracts';
import { cn } from '@shop/ui';
import Link from 'next/link';

import { WHOLE_ROW } from '../staff/whole-row';
import { orderHref } from './list-query';

interface OrderLinkProps {
  order: Pick<AdminOrderSummary, 'id' | 'number'>;
  /** The list's address with its filters, to come back to (#477 V22). */
  list?: string;
  /** The link covers its whole row, which is marked with `WHOLE_ROW.row`. */
  wholeRow?: boolean;
}

/** An order's number, leading to its page. */
export function OrderLink({ order, list, wholeRow = false }: OrderLinkProps) {
  return (
    <Link
      href={orderHref(order.id, list)}
      className={cn(
        'font-semibold text-primary underline-offset-4 hover:underline',
        wholeRow && WHOLE_ROW.link,
      )}
    >
      №{order.number}
    </Link>
  );
}
