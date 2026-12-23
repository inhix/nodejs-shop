'use client';

import type { StoreCategory } from '@shop/contracts';
import { useLocale } from 'next-intl';
import { useCallback, useState } from 'react';

export type CategoriesState =
  { status: 'idle' | 'loading' | 'error' } | { status: 'ready'; items: StoreCategory[] };

/**
 * The categories from `/api/categories` (#349, decision 5), loaded when `load` is first called,
 * from the event that opens the menu or the search panel, so no page waits for them. A failed
 * load is tried again on the next call.
 */
export function useCategories(): { categories: CategoriesState; load: () => void } {
  const locale = useLocale();
  const [categories, setCategories] = useState<CategoriesState>({ status: 'idle' });
  const load = useCallback(() => {
    if (categories.status === 'loading' || categories.status === 'ready') return;
    setCategories({ status: 'loading' });
    fetch(`/api/categories?locale=${locale}`)
      .then((response) => {
        if (!response.ok) throw new Error(`categories: ${String(response.status)}`);
        return response.json();
      })
      // Our own route handler checked the API's answer against the contract (category-list.ts).
      .then((body: { items: StoreCategory[] }) => {
        setCategories({ status: 'ready', items: body.items });
      })
      .catch(() => {
        setCategories({ status: 'error' });
      });
  }, [categories.status, locale]);
  return { categories, load };
}
