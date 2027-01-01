'use client';

import type { ProductSummary, StoreProductList } from '@shop/contracts';
import { buttonVariants } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';

import { Link } from '../i18n/navigation';
import { FIRST_PHOTOS } from '../images/first-photos';
import type { CatalogQuery } from './catalog-params';
import { CATALOG_PAGE_SIZE } from './page-size';
import { appendProducts } from './append-products';
import { ProductCard } from './product-card';

type Loading = 'idle' | 'loading' | 'failed';

/**
 * The catalog's products with "Показати ще" under them (#359, #355 decision 4). The button is a
 * link to the next page, so it works without JavaScript; with it, a press appends the next page
 * here from `/api/products`, moves the focus to the first new product and says how many are
 * shown. The address does not change: a reload starts from the first page.
 */
export function ProductGrid({
  initial,
  path,
  query,
}: {
  initial: StoreProductList;
  /** The listing's path, for the no-JavaScript link to the next page. */
  path: string;
  /** The page's query without the cursor (as in the URL) plus `locale` and `category`. */
  query: { url: CatalogQuery; api: CatalogQuery };
}) {
  const t = useTranslations('Catalog');
  const [items, setItems] = useState<ProductSummary[]>(initial.items);
  const [cursor, setCursor] = useState(initial.nextCursor);
  const [loading, setLoading] = useState<Loading>('idle');
  const [announcement, setAnnouncement] = useState('');
  const firstNew = useRef<number | null>(null);
  const list = useRef<HTMLUListElement>(null);

  // After an append, the keyboard continues from the first new product. The page does not
  // scroll to it: the new products appear where the button was, and the view stays put.
  useEffect(() => {
    if (firstNew.current === null) return;
    list.current?.querySelectorAll('a')[firstNew.current]?.focus({ preventScroll: true });
    firstNew.current = null;
  }, [items]);

  function loadMore(next: string) {
    setLoading('loading');
    // A ticked detail filter repeats its key (`color=blue&color=white`).
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query.api)) {
      for (const item of Array.isArray(value) ? value : [value]) params.append(key, item);
    }
    params.set('cursor', next);
    fetch(`/api/products?${params.toString()}`)
      .then((response) => {
        if (!response.ok) throw new Error(`products: ${String(response.status)}`);
        return response.json();
      })
      // Our own route handler checked the API's answer against the contract (product-list.ts).
      .then((page: StoreProductList) => {
        const all = appendProducts(items, page.items);
        firstNew.current = items.length;
        setItems(all);
        setCursor(page.nextCursor);
        setLoading('idle');
        setAnnouncement(t('pagination.shown', { count: all.length }));
      })
      .catch(() => {
        setLoading('failed');
      });
  }

  return (
    <div className="flex flex-col items-center gap-6">
      <ul ref={list} className="grid w-full grid-cols-2 gap-4 max-md:gap-2.5 md:grid-cols-3">
        {items.map((product, index) => (
          <li key={product.id}>
            <ProductCard product={product} eager={index < FIRST_PHOTOS} />
          </li>
        ))}
      </ul>
      <p role="status" className="sr-only">
        {announcement}
      </p>
      {/* E1: "Показано 12 із 48" (#381); the total is the first page's, the list doesn't move. */}
      <p className="text-sm text-muted-foreground tabular-nums">
        {t('pagination.shownOf', { shown: items.length, total: initial.total })}
      </p>
      {cursor !== null && (
        <div className="flex flex-col items-center gap-2">
          <Link
            href={{ pathname: path, query: { ...query.url, cursor } }}
            rel="next"
            aria-disabled={loading === 'loading' || undefined}
            onClick={(event) => {
              event.preventDefault();
              if (loading !== 'loading') loadMore(cursor);
            }}
            className={buttonVariants({ variant: 'outline', className: 'h-12 min-w-56 px-6' })}
          >
            {loading === 'loading'
              ? t('pagination.loading')
              : t('pagination.moreCount', {
                  // "Показати ще 12": a page, or what is left of the total.
                  count: Math.max(1, Math.min(CATALOG_PAGE_SIZE, initial.total - items.length)),
                })}
          </Link>
          {loading === 'failed' && (
            <p role="alert" className="text-sm text-destructive">
              {t('pagination.failed')}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
