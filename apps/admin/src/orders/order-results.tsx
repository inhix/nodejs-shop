import type { AdminOrderList } from '@shop/contracts';
import type { Loaded } from '@shop/next-session/api-result';
import { Alert, AlertDescription } from '@shop/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { attentionHref } from '../attention/attention-view';
import { ListPages } from '../staff/list-pages';
import { isFiltered, ordersHref } from './list-query';
import type { OrdersView } from './list-query';
import { OrderTable } from './order-table';

interface OrderResultsProps {
  view: OrdersView;
  loaded: Loaded<AdminOrderList>;
  /** Nothing waits for staff, here or in the attention list (#477 V3). */
  allDone: boolean;
}

/** The page of orders with its paging, or why there is none. */
export function OrderResults({ view, loaded, allDone }: OrderResultsProps) {
  const t = useTranslations('Orders');
  if (!loaded.ok) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{t('unavailable')}</AlertDescription>
      </Alert>
    );
  }
  const { items, nextCursor } = loaded.data;
  const { cursor, ...firstPage } = view;
  const empty =
    view.problem !== undefined
      ? 'problem.none'
      : isFiltered(view)
        ? 'notFound'
        : view.view === 'action'
          ? allDone
            ? 'nothingToDo'
            : 'nothingHere'
          : 'empty';
  return (
    <>
      {items.length === 0 ? (
        <p className="py-8 text-muted-foreground">
          {t(cursor === undefined ? empty : 'noMore')}
          {cursor === undefined && empty === 'nothingHere' && (
            <>
              {' '}
              <Link href={attentionHref()} className="underline underline-offset-4">
                {t('seeAttention')}
              </Link>
            </>
          )}
        </p>
      ) : (
        <OrderTable orders={items} list={ordersHref(view)} />
      )}
      <ListPages
        first={cursor === undefined ? undefined : ordersHref(firstPage)}
        next={nextCursor === null ? undefined : ordersHref({ ...view, cursor: nextCursor })}
      />
    </>
  );
}
