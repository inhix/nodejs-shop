import { PRODUCT_STATUSES } from '@shop/contracts';
import { Button, buttonVariants, FormField } from '@shop/ui';
import Form from 'next/form';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { CategoryOptions } from '../categories/category-options';
import type { CategoryOption } from '../categories/category-tree';
import { SelectField } from '../staff/select-field';
import { isFiltered, productsHref } from './list-query';
import type { ProductsView } from './list-query';

interface ProductFiltersProps {
  view: ProductsView;
  categories: readonly CategoryOption[];
}

/** The search and filters. A GET form: it works without JavaScript too. */
export function ProductFilters({ view, categories }: ProductFiltersProps) {
  const t = useTranslations('Products');
  const tStatus = useTranslations('ProductStatus');
  return (
    // The key resets the fields when a link, not the form, changed the filters.
    <Form
      key={productsHref(view)}
      action="/products"
      className="grid grid-cols-2 items-end gap-3 lg:grid-cols-[2fr_1.5fr_1fr_auto]"
    >
      <div className="col-span-2 lg:col-span-1">
        <FormField
          name="q"
          type="search"
          label={t('search')}
          placeholder={t('searchPlaceholder')}
          maxLength={100}
          defaultValue={view.q}
        />
      </div>
      <SelectField name="category" label={t('columns.category')} value={view.category}>
        <option value="">{t('anyCategory')}</option>
        <CategoryOptions options={categories} />
      </SelectField>
      <SelectField name="status" label={t('columns.status')} value={view.status}>
        <option value="">{t('anyStatus')}</option>
        {PRODUCT_STATUSES.map((status) => (
          <option key={status} value={status}>
            {tStatus(status)}
          </option>
        ))}
      </SelectField>
      <div className="col-span-2 flex gap-2 lg:col-span-1">
        <Button type="submit">{t('apply')}</Button>
        {isFiltered(view) && (
          <Link href="/products" className={buttonVariants({ variant: 'ghost' })}>
            {t('reset')}
          </Link>
        )}
      </div>
    </Form>
  );
}
