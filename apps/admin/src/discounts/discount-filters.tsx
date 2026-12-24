import { Button, buttonVariants, FormField } from '@shop/ui';
import Form from 'next/form';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { SelectField } from '../staff/select-field';
import { discountsHref, isFiltered, SWITCHES } from './list-query';
import type { DiscountsView } from './list-query';

/** The search and filter. A GET form: it works without JavaScript too. */
export function DiscountFilters({ view }: { view: DiscountsView }) {
  const t = useTranslations('Discounts');
  return (
    // The key resets the fields when a link, not the form, changed the filters.
    <Form
      key={discountsHref(view)}
      action="/discounts"
      className="grid items-end gap-3 sm:grid-cols-[2fr_1fr_auto]"
    >
      <FormField
        name="q"
        type="search"
        label={t('search')}
        placeholder={t('searchPlaceholder')}
        maxLength={32}
        defaultValue={view.q}
      />
      <SelectField name="state" label={t('switch')} value={view.state}>
        <option value="">{t('any')}</option>
        {SWITCHES.map((state) => (
          <option key={state} value={state}>
            {t(`switches.${state}`)}
          </option>
        ))}
      </SelectField>
      <div className="flex gap-2">
        <Button type="submit">{t('apply')}</Button>
        {isFiltered(view) && (
          <Link href="/discounts" className={buttonVariants({ variant: 'ghost' })}>
            {t('reset')}
          </Link>
        )}
      </div>
    </Form>
  );
}
