import { STORE_PRODUCT_SORTS } from '@shop/contracts';
import { Button, Input, Label } from '@shop/ui';
import { useTranslations } from 'next-intl';
import Form from 'next/form';

import type { CatalogFilters, PriceField } from './catalog-params';

/**
 * GET forms that put the filters in the URL: without JavaScript they are plain forms, with it
 * `next/form` navigates on the client. `action` is the listing's localized path. Neither form
 * sends a cursor, so a new search or filter starts from the first page.
 */
interface FormProps {
  action: string;
  filters: CatalogFilters;
}

/** Hidden copies of what the other form owns, so submitting one keeps the other's values. */
function Hidden({ values }: { values: Record<string, string | number | undefined> }) {
  return Object.entries(values).map(([name, value]) =>
    value === undefined ? null : <input key={name} type="hidden" name={name} value={value} />,
  );
}

/** A new search drops the sort, so it gets the default: relevance. */
export function SearchForm({ action, filters }: FormProps) {
  const t = useTranslations('Catalog.search');
  return (
    <Form action={action} role="search" className="flex gap-2">
      <Label htmlFor="catalog-q" className="sr-only">
        {t('label')}
      </Label>
      <Input
        id="catalog-q"
        type="search"
        name="q"
        defaultValue={filters.q}
        placeholder={t('placeholder')}
        maxLength={100}
      />
      <Hidden
        values={{
          minPrice: filters.minPrice,
          maxPrice: filters.maxPrice,
          inStock: filters.inStock ? 'true' : undefined,
        }}
      />
      <Button type="submit">{t('submit')}</Button>
    </Form>
  );
}

function PriceInput({
  field,
  value,
  invalid,
}: {
  field: PriceField;
  value: number | undefined;
  invalid: boolean;
}) {
  const t = useTranslations('Catalog.filters');
  const id = `catalog-${field}`;
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id}>{t(field)}</Label>
      <Input
        id={id}
        name={field}
        inputMode="numeric"
        pattern="[0-9]*"
        defaultValue={value}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? `${id}-error` : undefined}
      />
      {invalid && (
        <p id={`${id}-error`} className="text-xs text-destructive">
          {t('invalidPrice')}
        </p>
      )}
    </div>
  );
}

export function FiltersForm({ action, filters, invalid }: FormProps & { invalid: PriceField[] }) {
  const t = useTranslations('Catalog');
  // Sorting by relevance needs a search query; the default is relevance with one, newest without.
  const sorts = STORE_PRODUCT_SORTS.filter(
    (sort) => sort !== 'relevance' || filters.q !== undefined,
  );
  const sort = filters.sort ?? (filters.q === undefined ? 'newest' : 'relevance');
  return (
    <Form action={action} className="flex flex-col gap-3 text-sm">
      <h2 className="font-sans font-semibold">{t('filters.title')}</h2>
      <Hidden values={{ q: filters.q }} />
      <div className="grid grid-cols-2 gap-2">
        {(['minPrice', 'maxPrice'] as const).map((field) => (
          <PriceInput
            key={field}
            field={field}
            value={filters[field]}
            invalid={invalid.includes(field)}
          />
        ))}
      </div>
      <Label className="font-normal">
        <input type="checkbox" name="inStock" value="true" defaultChecked={filters.inStock} />
        {t('filters.inStock')}
      </Label>
      <div className="flex flex-col gap-1">
        <Label htmlFor="catalog-sort">{t('filters.sort')}</Label>
        <select
          id="catalog-sort"
          name="sort"
          defaultValue={sort}
          className="h-8 rounded-lg border border-input bg-transparent px-2"
        >
          {sorts.map((value) => (
            <option key={value} value={value}>
              {t(`sort.${value}`)}
            </option>
          ))}
        </select>
      </div>
      <Button type="submit" variant="secondary">
        {t('filters.apply')}
      </Button>
    </Form>
  );
}
