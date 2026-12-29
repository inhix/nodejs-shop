import type { AdminProductList, Locale } from '@shop/contracts';
import type { Loaded } from '@shop/next-session/api-result';
import { Alert, AlertDescription } from '@shop/ui';
import { useTranslations } from 'next-intl';

import type { CategoryOption } from '../categories/category-tree';
import { ListPages } from '../staff/list-pages';
import { BulkProducts } from './bulk-products';
import { isFiltered, productsHref } from './list-query';
import type { ProductsView } from './list-query';
import { ProductFilters } from './product-filters';

interface ProductResultsProps {
  view: ProductsView;
  loaded: Loaded<AdminProductList>;
  categories: readonly CategoryOption[];
  /** The languages customers can choose. */
  languages: readonly Locale[];
}

/** The filters and the page of products with its paging, or why there is none. */
export function ProductResults({ view, loaded, categories, languages }: ProductResultsProps) {
  const t = useTranslations('Products');
  const { items, nextCursor } = loaded.ok ? loaded.data : { items: [], nextCursor: null };
  const { cursor, ...firstPage } = view;
  const { category, ...rest } = firstPage;
  const nothing = cursor === undefined ? (isFiltered(view) ? 'notFound' : 'empty') : 'noMore';
  return (
    <BulkProducts
      // Another page or filter starts anew, with nothing chosen.
      key={productsHref(view)}
      products={items}
      categories={categories}
      // One staff look for as well, although customers cannot choose it yet.
      languages={view.untranslated === undefined ? languages : [...languages, view.untranslated]}
      filter={{ ...rest, ...(category !== undefined && { categoryId: category }) }}
      more={cursor !== undefined || nextCursor !== null}
      filters={<ProductFilters view={view} categories={categories} />}
      pages={
        <ListPages
          first={cursor === undefined ? undefined : productsHref(firstPage)}
          next={nextCursor === null ? undefined : productsHref({ ...view, cursor: nextCursor })}
        />
      }
      empty={
        loaded.ok ? (
          <p className="py-8 text-muted-foreground">{t(nothing)}</p>
        ) : (
          <Alert variant="destructive">
            <AlertDescription>{t('unavailable')}</AlertDescription>
          </Alert>
        )
      }
    />
  );
}
