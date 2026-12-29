'use client';

import type { AdminProductSummary, Locale } from '@shop/contracts';
import { Button } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import type { ReactNode } from 'react';

import type { CategoryOption } from '../categories/category-tree';
import { BulkChange } from './bulk-change';
import type { BulkSelection } from './bulk-edit';
import { ProductTable } from './product-table';

interface BulkProductsProps {
  products: readonly AdminProductSummary[];
  categories: readonly CategoryOption[];
  /** Whose missing names the list shows. */
  languages: readonly Locale[];
  /** What the list was narrowed to, for choosing all that it finds. */
  filter: Extract<BulkSelection, { filter: unknown }>['filter'];
  /** Whether the list goes on beyond this page. */
  more: boolean;
  filters: ReactNode;
  pages: ReactNode;
  /** In the table's place when there are no products. */
  empty: ReactNode;
}

type Chosen = ReadonlySet<string> | 'all';

/**
 * The list of products, some of which can be chosen and changed together (#725). While they are
 * being changed, the list makes way. It stays mounted when its last product leaves the filter, so
 * that the result and its undo are not lost.
 */
export function BulkProducts(props: BulkProductsProps) {
  const { products, categories, languages, filter, more, filters, pages, empty } = props;
  const t = useTranslations('BulkProducts');
  const [chosen, setChosen] = useState<Chosen>(new Set());
  const [changing, setChanging] = useState(false);
  const all = products.map(({ id }) => id);
  const isChosen = (id: string) => chosen === 'all' || chosen.has(id);
  const here = all.filter(isChosen);
  const choose = (ids: readonly string[], on: boolean) => {
    setChosen(new Set(on ? [...here, ...ids] : here.filter((id) => !ids.includes(id))));
  };

  if (changing) {
    return (
      <BulkChange
        selection={chosen === 'all' ? { filter } : { ids: [...chosen] }}
        categories={categories}
        onClose={() => {
          setChanging(false);
          setChosen(new Set());
        }}
      />
    );
  }
  return (
    <>
      {filters}
      {products.length === 0 ? (
        empty
      ) : (
        <>
          <div className="sticky top-14 z-20 flex min-h-14 flex-wrap items-center gap-x-4 gap-y-2 border-b bg-background py-2 text-sm">
            <label className="flex items-center gap-3 py-1">
              <input
                type="checkbox"
                className="size-5"
                checked={here.length === all.length}
                ref={(box) => {
                  if (box !== null) {
                    box.indeterminate = here.length > 0 && here.length < all.length;
                  }
                }}
                onChange={({ target }) => {
                  choose(all, target.checked);
                }}
              />
              {t('page')}
            </label>
            <span aria-live="polite" className="text-muted-foreground empty:hidden">
              {here.length > 0 &&
                (chosen === 'all' ? t('chosenAll') : t('chosen', { count: here.length }))}
            </span>
            {more && chosen !== 'all' && here.length === all.length && (
              <Button
                variant="ghost"
                onClick={() => {
                  setChosen('all');
                }}
              >
                {t('chooseAll')}
              </Button>
            )}
            {here.length > 0 && (
              <Button
                className="h-10 px-4"
                onClick={() => {
                  setChanging(true);
                }}
              >
                {t('change')}
              </Button>
            )}
          </div>
          <ProductTable
            products={products}
            categories={categories}
            languages={languages}
            choice={({ id, name }) => (
              <input
                type="checkbox"
                className="size-5"
                aria-label={t('one', { name: name.uk })}
                checked={isChosen(id)}
                onChange={({ target }) => {
                  choose([id], target.checked);
                }}
              />
            )}
          />
        </>
      )}
      {pages}
    </>
  );
}
