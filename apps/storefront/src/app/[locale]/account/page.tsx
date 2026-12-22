import { orderListSchema } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { Alert, AlertDescription, Button } from '@shop/ui';
import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';

import { signOut } from '../../../account/auth-actions';
import { OrderList } from '../../../account/order-list';
import { requireAccount } from '../../../account/require-account';
import { VerificationNotice } from '../../../account/verification-notice';
import { getApiClient } from '../../../api-client';
import { Link } from '../../../i18n/navigation';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations({ locale: await getLocale(), namespace: 'Account' });
  return { title: t('title'), robots: { index: false, follow: false } };
}

/** How many orders the overview shows (#336, decision 5). */
const RECENT_ORDERS = 3;

/**
 * The account's overview (#314, #336): a greeting, the email (and the notice while it is not
 * verified), the latest orders and sign-out. A guest goes to sign in and comes back here.
 */
export default async function AccountPage() {
  const locale = (await getLocale()) === 'en' ? 'en' : 'uk';
  const t = await getTranslations('Account');
  const me = await requireAccount(locale, '/account');
  const client = await getApiClient();
  const recent = await load(orderListSchema, () =>
    client.GET('/me/orders', { params: { query: { limit: RECENT_ORDERS } } }),
  );
  return (
    <div className="flex max-w-xl flex-col gap-6">
      <h1 className="text-3xl font-semibold">{t('title')}</h1>
      {me.ok ? (
        <div className="flex flex-col gap-1">
          <p className="text-lg">{t('greeting', { name: me.data.firstName })}</p>
          <p className="text-muted-foreground">{me.data.email}</p>
        </div>
      ) : (
        <Alert variant="destructive">
          <AlertDescription>{t('unavailable')}</AlertDescription>
        </Alert>
      )}
      {me.ok && !me.data.emailVerified && <VerificationNotice email={me.data.email} />}
      <section aria-labelledby="recent-orders" className="flex flex-col gap-3">
        <h2 id="recent-orders" className="text-xl font-semibold">
          {t('recentOrders')}
        </h2>
        {!recent.ok && <p className="text-sm">{t('ordersUnavailable')}</p>}
        {recent.ok && recent.data.items.length === 0 && <p className="text-sm">{t('noOrders')}</p>}
        {recent.ok && recent.data.items.length > 0 && (
          <>
            <OrderList orders={recent.data.items} locale={locale} />
            <Link
              href="/account/orders"
              className="text-sm font-medium underline underline-offset-4"
            >
              {t('allOrders')}
            </Link>
          </>
        )}
      </section>
      <form action={signOut}>
        <input type="hidden" name="locale" value={locale} />
        <Button type="submit" variant="outline">
          {t('signOut')}
        </Button>
      </form>
    </div>
  );
}
