import { orderListSchema } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { Alert, AlertDescription } from '@shop/ui';
import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';

import { OrderList } from '../../../../account/order-list';
import { requireAccount } from '../../../../account/require-account';
import { getApiClient } from '../../../../api-client';
import { Link } from '../../../../i18n/navigation';
import { siteLocale } from '../../../../i18n/site-locale';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations({ locale: await getLocale(), namespace: 'Account' });
  return { title: t('ordersTitle'), robots: { index: false, follow: false } };
}

/** Orders per page (#336, decision 2). */
const PAGE_SIZE = 20;
const CURSOR = /^[A-Za-z0-9_-]{1,512}$/;

/**
 * The customer's orders, newest first (#336), 20 at a time: "Показати ще" is a link to the
 * next page (the API pages with a cursor). Guest orders placed with the same email appear once
 * it is verified, so an unverified account is told so.
 */
export default async function AccountOrdersPage({
  searchParams,
}: PageProps<'/[locale]/account/orders'>) {
  const locale = siteLocale(await getLocale());
  const t = await getTranslations('Account');
  const me = await requireAccount(locale, '/account/orders');
  const raw = (await searchParams).cursor;
  const cursor = typeof raw === 'string' && CURSOR.test(raw) ? raw : undefined;
  const client = await getApiClient();
  const page = await load(orderListSchema, () =>
    client.GET('/me/orders', {
      params: { query: { limit: PAGE_SIZE, ...(cursor === undefined ? {} : { cursor }) } },
    }),
  );
  return (
    <div className="flex max-w-xl flex-col gap-6">
      <h1 className="text-[2.75rem] leading-tight font-semibold max-md:text-[2rem]">
        {t('ordersTitle')}
      </h1>
      {me.ok && !me.data.emailVerified && (
        <p className="text-sm text-muted-foreground">{t('guestOrdersNote')}</p>
      )}
      {!page.ok && (
        <Alert variant="destructive">
          <AlertDescription>{t('ordersUnavailable')}</AlertDescription>
        </Alert>
      )}
      {page.ok && page.data.items.length === 0 && (
        <p>{cursor === undefined ? t('noOrders') : t('noMoreOrders')}</p>
      )}
      {page.ok && page.data.items.length > 0 && (
        <OrderList orders={page.data.items} locale={locale} />
      )}
      <div className="flex flex-wrap gap-4 text-sm font-medium">
        {page.ok && page.data.nextCursor !== null && (
          <Link
            href={{ pathname: '/account/orders', query: { cursor: page.data.nextCursor } }}
            className="underline underline-offset-4"
          >
            {t('moreOrders')}
          </Link>
        )}
        {cursor !== undefined && (
          <Link href="/account/orders" className="underline underline-offset-4">
            {t('newestOrders')}
          </Link>
        )}
      </div>
    </div>
  );
}
