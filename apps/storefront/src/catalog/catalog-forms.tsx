import type { StoreProductFacets } from '@shop/contracts';
import { Button, buttonVariants, cn, DialogClose, Input, Label } from '@shop/ui';
import { useTranslations } from 'next-intl';

import { Link } from '../i18n/navigation';
import type { CatalogFilters, CatalogQuery, PriceField } from './catalog-params';
import { toSearchParams } from './catalog-params';
import { isFabricListing } from '../fabric/fabric-text';
import { OptionFilters } from './filter-options';
import { LiveFiltersForm } from './live-filters-form';

/**
 * The filters (#355): a GET form that puts them in the URL. Without JavaScript it is a plain
 * form, with it `next/form` navigates on the client. `action` is the listing's localized path.
 * It sends no cursor, so new filters start from the first page, and it keeps the search and the
 * sort as hidden values. The same form sits in the sidebar from 1024 px and in the phone sheet,
 * with its own field ids in each (`idPrefix`).
 */
interface FiltersFormProps {
  action: string;
  filters: CatalogFilters;
  invalid: PriceField[];
  idPrefix: string;
  /** The detail filters' counts; `null` when they could not be loaded (price and stock stay). */
  facets: StoreProductFacets | null;
  /**
   * The sheet's form ends with "Скинути" and "Показати N товарів" fixed at the bottom; the
   * filters already apply as they change, so the button closes the sheet over the results.
   */
  sheet?: { resetHref: { pathname: string; query: CatalogQuery }; total: number | null };
}

/** The search query and the sort as hidden values, so applying filters keeps them. */
function Hidden({ values }: { values: Record<string, string | number | undefined> }) {
  return Object.entries(values).map(([name, value]) =>
    value === undefined ? null : <input key={name} type="hidden" name={name} value={value} />,
  );
}

function PriceInput({
  field,
  value,
  invalid,
  idPrefix,
}: {
  field: PriceField;
  value: number | undefined;
  invalid: boolean;
  idPrefix: string;
}) {
  const t = useTranslations('Catalog.filters');
  const id = `${idPrefix}-${field}`;
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id} className="font-normal text-muted-foreground">
        {t(field)}
      </Label>
      <Input
        id={id}
        name={field}
        inputMode="numeric"
        pattern="[0-9]*"
        defaultValue={value}
        className="h-10"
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

const groupTitle = 'text-[0.9375rem] font-semibold';

export function FiltersForm({
  action,
  filters,
  invalid,
  idPrefix,
  facets,
  sheet,
}: FiltersFormProps) {
  const t = useTranslations('Catalog.filters');
  return (
    <LiveFiltersForm
      action={action}
      state={toSearchParams({ ...filters, cursor: undefined })}
      className={cn('group/filters flex flex-col gap-6 text-sm', sheet && 'flex-1')}
    >
      <Hidden values={{ q: filters.q, sort: filters.sort }} />
      {/* The fabric filters, on a listing of fabric alone (owner, #381). */}
      {facets !== null && isFabricListing(facets.measure) && (
        <OptionFilters facets={facets} filters={filters} idPrefix={idPrefix} />
      )}
      <fieldset className="flex flex-col gap-2">
        <legend className={`${groupTitle} mb-2`}>{t('price')}</legend>
        <div className="grid grid-cols-2 gap-2">
          {(['minPrice', 'maxPrice'] as const).map((field) => (
            <PriceInput
              key={field}
              field={field}
              value={filters[field]}
              invalid={invalid.includes(field)}
              idPrefix={idPrefix}
            />
          ))}
        </div>
      </fieldset>
      <fieldset className="flex flex-col gap-2">
        <legend className={`${groupTitle} mb-2`}>{t('availability')}</legend>
        <Label className="font-normal">
          <input
            type="checkbox"
            name="inStock"
            value="true"
            defaultChecked={filters.inStock}
            className="size-4 accent-primary"
          />
          {t('inStock')}
        </Label>
      </fieldset>
      {sheet === undefined ? (
        // Only without JavaScript: with it, the filters apply as they change.
        <Button type="submit" variant="outline" className="h-10 group-data-live/filters:hidden">
          {t('apply')}
        </Button>
      ) : (
        <div className="sticky bottom-0 -mx-4 mt-auto grid grid-cols-[auto_1fr] gap-2 border-t bg-background px-4 py-3">
          <Link
            href={sheet.resetHref}
            scroll={false}
            className={buttonVariants({ variant: 'outline', className: 'h-12 px-5' })}
          >
            {t('reset')}
          </Link>
          {/* Submits without JavaScript; with it, closes the sheet over the updated results. */}
          <DialogClose asChild>
            <Button type="submit" className="h-12">
              {sheet.total === null ? t('show') : t('showCount', { count: sheet.total })}
            </Button>
          </DialogClose>
        </div>
      )}
    </LiveFiltersForm>
  );
}
