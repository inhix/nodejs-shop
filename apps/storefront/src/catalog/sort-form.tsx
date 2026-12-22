'use client';

import type { StoreProductSort } from '@shop/contracts';
import { useTranslations } from 'next-intl';
import Form from 'next/form';
import { useRef } from 'react';

/**
 * The sort above the results (#355, decision 2): a GET form that applies as soon as the choice
 * changes. Without JavaScript a button submits it. The filters and the search travel along as
 * hidden values; a new sort starts from the first page.
 */
export function SortForm({
  action,
  sorts,
  sort,
  keep,
  className,
}: {
  action: string;
  sorts: readonly StoreProductSort[];
  sort: StoreProductSort;
  /** The rest of the query, kept as hidden values. */
  keep: Record<string, string>;
  className?: string;
}) {
  const t = useTranslations('Catalog');
  const form = useRef<HTMLFormElement>(null);
  return (
    <Form ref={form} action={action} className={className}>
      {Object.entries(keep).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <label htmlFor="catalog-sort" className="sr-only">
        {t('filters.sort')}
      </label>
      <select
        id="catalog-sort"
        name="sort"
        defaultValue={sort}
        onChange={() => form.current?.requestSubmit()}
        className="h-10 w-full border border-input bg-background px-3 text-[0.9375rem]"
      >
        {sorts.map((value) => (
          <option key={value} value={value}>
            {t(`sort.${value}`)}
          </option>
        ))}
      </select>
      <noscript>
        <button type="submit" className="mt-2 underline underline-offset-4">
          {t('filters.applySort')}
        </button>
      </noscript>
    </Form>
  );
}
