import type { AdminDiscountCodeList } from '@shop/contracts';
import type { Loaded } from '@shop/next-session/api-result';
import { Alert, AlertDescription } from '@shop/ui';
import { useTranslations } from 'next-intl';

import { ListPages } from '../staff/list-pages';
import { DiscountTable } from './discount-table';
import { discountsHref, isFiltered } from './list-query';
import type { DiscountsView } from './list-query';

interface DiscountResultsProps {
  view: DiscountsView;
  loaded: Loaded<AdminDiscountCodeList>;
}

/** The page of codes with its paging, or why there is none. */
export function DiscountResults({ view, loaded }: DiscountResultsProps) {
  const t = useTranslations('Discounts');
  if (!loaded.ok) {
    return (
      <Alert variant="destructive">
        <AlertDescription>
          {t(loaded.error.code === 'forbidden' ? 'forbidden' : 'unavailable')}
        </AlertDescription>
      </Alert>
    );
  }
  const { items, nextCursor } = loaded.data;
  const { cursor, ...firstPage } = view;
  const empty = isFiltered(view) ? 'notFound' : 'empty';
  return (
    <>
      {items.length === 0 ? (
        <p className="py-8 text-muted-foreground">{t(cursor === undefined ? empty : 'noMore')}</p>
      ) : (
        <DiscountTable codes={items} />
      )}
      <ListPages
        first={cursor === undefined ? undefined : discountsHref(firstPage)}
        next={nextCursor === null ? undefined : discountsHref({ ...view, cursor: nextCursor })}
      />
    </>
  );
}
