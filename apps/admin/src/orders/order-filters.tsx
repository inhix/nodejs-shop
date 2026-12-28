import { PAYMENT_METHODS } from '@shop/contracts';
import { Button, buttonVariants, FormField } from '@shop/ui';
import Form from 'next/form';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { ListTabs } from '../staff/list-tabs';
import { SelectField } from '../staff/select-field';
import { isFiltered, ordersHref, statusOptions } from './list-query';
import type { OrdersView } from './list-query';

/** The two views, then the search and filters. A GET form: the search works without JavaScript too. */
export function OrderFilters({ view }: { view: OrdersView }) {
  const t = useTranslations('Orders');
  const tStatus = useTranslations('OrderStatus');
  return (
    <div className="flex flex-col gap-4">
      <ListTabs
        label={t('viewsLabel')}
        tabs={(['action', 'all'] as const).map((name) => ({
          href: ordersHref({ view: name }),
          text: t(`views.${name}`),
          current: view.view === name,
        }))}
      />
      {view.problem !== undefined && (
        <p className="text-sm">
          {t(`problem.${view.problem}`)}{' '}
          <Link href={ordersHref({ view: 'all' })} className="underline underline-offset-4">
            {t('problem.all')}
          </Link>
        </p>
      )}
      {/* The key resets the fields when a link, not the form, changed the filters. */}
      <Form
        key={ordersHref(view)}
        action="/orders"
        className="grid grid-cols-2 items-end gap-3 lg:grid-cols-[2fr_1.5fr_1fr_1fr_1fr_auto]"
      >
        {view.view === 'all' && <input type="hidden" name="view" value="all" />}
        {view.problem !== undefined && <input type="hidden" name="problem" value={view.problem} />}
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
        <SelectField
          name="status"
          label={t('columns.status')}
          value={view.status}
          options={[
            { value: '', label: t('anyStatus') },
            ...statusOptions(view.view).map((status) => ({
              value: status,
              label: tStatus(status),
            })),
          ]}
        />
        <SelectField
          name="method"
          label={t('columns.payment')}
          value={view.method}
          options={[
            { value: '', label: t('anyMethod') },
            ...PAYMENT_METHODS.map((method) => ({ value: method, label: t(`methods.${method}`) })),
          ]}
        />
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
