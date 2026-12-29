import { PRODUCT_STATUSES } from '@shop/contracts';
import { Button, buttonVariants, FormField } from '@shop/ui';
import Form from 'next/form';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { categoryOptions } from '../categories/category-options';
import type { CategoryOption } from '../categories/category-tree';
import { TRANSLATIONS } from '../staff/languages';
import { SelectField } from '../staff/select-field';
import { isFiltered, productsHref } from './list-query';
import type { ProductsView } from './list-query';

interface ProductFiltersProps {
  view: ProductsView;
  categories: readonly CategoryOption[];
}

/** The search and filters. A GET form: the search works without JavaScript too. */
export function ProductFilters({ view, categories }: ProductFiltersProps) {
  const t = useTranslations('Products');
  const tStatus = useTranslations('ProductStatus');
  return (
    // The key resets the fields when a link, not the form, changed the filters.
    <Form
      key={productsHref(view)}
      action="/products"
      className="grid grid-cols-2 items-end gap-3 lg:grid-cols-3 xl:grid-cols-[2fr_1.5fr_1fr_1fr_auto]"
    >
      <div className="col-span-2 lg:col-span-3 xl:col-span-1">
        <FormField
          name="q"
          type="search"
          label={t('search')}
          placeholder={t('searchPlaceholder')}
          maxLength={100}
          defaultValue={view.q}
        />
      </div>
      <SelectField
        name="category"
        label={t('columns.category')}
        value={view.category}
        options={[{ value: '', label: t('anyCategory') }, ...categoryOptions(categories)]}
      />
      <SelectField
        name="status"
        label={t('columns.status')}
        value={view.status}
        options={[
          { value: '', label: t('anyStatus') },
          ...PRODUCT_STATUSES.map((status) => ({ value: status, label: tStatus(status) })),
        ]}
      />
      <div className="col-span-2 lg:col-span-1">
        <SelectField
          name="untranslated"
          label={t('translation')}
          value={view.untranslated}
          options={[
            { value: '', label: t('anyTranslation') },
            ...TRANSLATIONS.map((language) => ({
              value: language,
              label: t(`withoutName.${language}`),
            })),
          ]}
        />
      </div>
      <div className="col-span-2 flex gap-2 lg:col-span-3 xl:col-span-1">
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
