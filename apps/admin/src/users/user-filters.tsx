import { Button, buttonVariants, FormField } from '@shop/ui';
import Form from 'next/form';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { ListTabs } from '../staff/list-tabs';
import { USER_VIEWS, usersHref } from './list-query';
import type { UsersView } from './list-query';

/** Staff or customers, then the search. A GET form: it works without JavaScript too. */
export function UserFilters({ view }: { view: UsersView }) {
  const t = useTranslations('Users');
  return (
    <div className="flex flex-col gap-4">
      <ListTabs
        label={t('viewsLabel')}
        tabs={USER_VIEWS.map((name) => ({
          // A search goes along to the other tab: the person may be there.
          href: usersHref({ view: name, ...(view.q !== undefined && { q: view.q }) }),
          text: t(`views.${name}`),
          current: view.view === name,
        }))}
      />
      {/* The key resets the field when a link, not the form, changed the search. */}
      <Form
        key={usersHref(view)}
        action="/users"
        className="grid items-end gap-3 sm:grid-cols-[minmax(0,24rem)_auto]"
      >
        {view.view === 'customers' && <input type="hidden" name="view" value="customers" />}
        <FormField
          name="q"
          type="search"
          label={t('search')}
          placeholder={t('searchPlaceholder')}
          maxLength={254}
          defaultValue={view.q}
        />
        <div className="flex gap-2">
          <Button type="submit">{t('apply')}</Button>
          {view.q !== undefined && (
            <Link
              href={usersHref({ view: view.view })}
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
