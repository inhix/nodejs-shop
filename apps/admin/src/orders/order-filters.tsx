import { PAYMENT_METHODS } from '@shop/contracts';
import { Button, buttonVariants, cn, FormField, Label } from '@shop/ui';
import Form from 'next/form';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

import { isFiltered, ordersHref, statusOptions } from './list-query';
import type { OrdersView } from './list-query';

/** The two views, then the search and filters. A GET form: it works without JavaScript too. */
export function OrderFilters({ view }: { view: OrdersView }) {
  const t = useTranslations('Orders');
  const tStatus = useTranslations('OrderStatus');
  return (
    <div className="flex flex-col gap-4">
      <nav aria-label={t('viewsLabel')}>
        <ul className="flex gap-4 border-b">
          {(['action', 'all'] as const).map((name) => (
            <li key={name}>
              <Link
                href={ordersHref({ view: name })}
                aria-current={view.view === name ? 'page' : undefined}
                className={cn(
                  '-mb-px block border-b-2 border-transparent py-2 text-sm hover:text-primary',
                  view.view === name && 'border-primary font-semibold',
                )}
              >
                {t(`views.${name}`)}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      {/* The key resets the fields when a link, not the form, changed the filters. */}
      <Form
        key={ordersHref(view)}
        action="/orders"
        className="grid grid-cols-2 items-end gap-3 lg:grid-cols-[2fr_1.5fr_1fr_1fr_1fr_auto]"
      >
        {view.view === 'all' && <input type="hidden" name="view" value="all" />}
        <div className="col-span-2 lg:col-span-1">
          <FormField
            name="q"
            type="search"
            label={t('search')}
            placeholder={t('searchPlaceholder')}
            maxLength={254}
            defaultValue={view.q}
          />
        </div>
        <SelectField name="status" label={t('columns.status')} value={view.status}>
          <option value="">{t('anyStatus')}</option>
          {statusOptions(view.view).map((status) => (
            <option key={status} value={status}>
              {tStatus(status)}
            </option>
          ))}
        </SelectField>
        <SelectField name="method" label={t('columns.payment')} value={view.method}>
          <option value="">{t('anyMethod')}</option>
          {PAYMENT_METHODS.map((method) => (
            <option key={method} value={method}>
              {t(`methods.${method}`)}
            </option>
          ))}
        </SelectField>
        <FormField name="from" type="date" label={t('from')} defaultValue={view.from} />
        <FormField name="to" type="date" label={t('to')} defaultValue={view.to} />
        <div className="col-span-2 flex gap-2 lg:col-span-1">
          <Button type="submit">{t('apply')}</Button>
          {isFiltered(view) && (
            <Link
              href={ordersHref({ view: view.view })}
              className={buttonVariants({ variant: 'ghost' })}
            >
              {t('reset')}
            </Link>
          )}
        </div>
      </Form>
    </div>
  );
}

interface SelectFieldProps {
  name: string;
  label: string;
  value: string | undefined;
  children: ReactNode;
}

function SelectField({ name, label, value, children }: SelectFieldProps) {
  const id = `field-${name}`;
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <select
        id={id}
        name={name}
        defaultValue={value ?? ''}
        className="h-8 w-full min-w-0 border border-input bg-background px-2 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm"
      >
        {children}
      </select>
    </div>
  );
}
