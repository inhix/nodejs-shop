import type { AdminOrderList } from '@shop/contracts';
import type { Loaded } from '@shop/next-session/api-result';
import { Alert, AlertDescription } from '@shop/ui';
import { useTranslations } from 'next-intl';

import { ListPages } from '../staff/list-pages';
import { isFiltered, ordersHref } from './list-query';
import type { OrdersView } from './list-query';
import { OrderTable } from './order-table';

interface OrderResultsProps {
  view: OrdersView;
  loaded: Loaded<AdminOrderList>;
}

/** The page of orders with its paging, or why there is none. */
export function OrderResults({ view, loaded }: OrderResultsProps) {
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
          ? 'nothingToDo'
          : 'empty';
  return (
    <>
      {items.length === 0 ? (
        <p className="py-8 text-muted-foreground">{t(cursor === undefined ? empty : 'noMore')}</p>
      ) : (
        <OrderTable orders={items} />
      )}
      <ListPages
        first={cursor === undefined ? undefined : ordersHref(firstPage)}
        next={nextCursor === null ? undefined : ordersHref({ ...view, cursor: nextCursor })}
      />
    </>
  );
}
