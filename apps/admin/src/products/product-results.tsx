import type { AdminProductList } from '@shop/contracts';
import type { Loaded } from '@shop/next-session/api-result';
import { Alert, AlertDescription } from '@shop/ui';
import { useTranslations } from 'next-intl';

import type { CategoryOption } from '../categories/category-tree';
import { ListPages } from '../staff/list-pages';
import { isFiltered, productsHref } from './list-query';
import type { ProductsView } from './list-query';
import { ProductTable } from './product-table';

interface ProductResultsProps {
  view: ProductsView;
  loaded: Loaded<AdminProductList>;
  categories: readonly CategoryOption[];
}

/** The page of products with its paging, or why there is none. */
export function ProductResults({ view, loaded, categories }: ProductResultsProps) {
  const t = useTranslations('Products');
  if (!loaded.ok) {
    return (
      <Alert variant="destructive">
        <AlertDescription>{t('unavailable')}</AlertDescription>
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
        <ProductTable products={items} categories={categories} />
      )}
      <ListPages
        first={cursor === undefined ? undefined : productsHref(firstPage)}
        next={nextCursor === null ? undefined : productsHref({ ...view, cursor: nextCursor })}
      />
    </>
  );
}
