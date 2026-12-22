import { userSchema } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { Alert, AlertDescription, Button } from '@shop/ui';
import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';

import { signOut } from '../../../account/auth-actions';
import { VerificationNotice } from '../../../account/verification-notice';
import { getApiClient } from '../../../api-client';
import { redirect } from '../../../i18n/navigation';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations({ locale: await getLocale(), namespace: 'Account' });
  return { title: t('title'), robots: { index: false, follow: false } };
}

/**
 * The customer's account (#314): a greeting, the email and sign-out for now; orders, password
 * and devices come in 5g. A guest, or a session the API no longer accepts, goes to sign in and
 * comes back here.
 */
export default async function AccountPage() {
  const locale = await getLocale();
  const t = await getTranslations('Account');
  const client = await getApiClient();
  const me = await load(userSchema, () => client.GET('/me'));
  if (!me.ok && me.error.status === 401) {
    redirect({ href: { pathname: '/login', query: { next: '/account' } }, locale });
  }
  return (
    <div className="flex max-w-xl flex-col gap-6">
      <h1 className="text-3xl font-semibold">{t('title')}</h1>
      {me.ok ? (
        <div className="flex flex-col gap-1">
          <p className="text-lg">{t('greeting', { name: me.data.firstName })}</p>
          <p className="text-muted-foreground">{me.data.email}</p>
        </div>
      ) : null}
      {me.ok && !me.data.emailVerified && <VerificationNotice email={me.data.email} />}
      {me.ok ? null : (
        <Alert variant="destructive">
          <AlertDescription>{t('unavailable')}</AlertDescription>
        </Alert>
      )}
      <form action={signOut}>
        <input type="hidden" name="locale" value={locale} />
        <Button type="submit" variant="outline">
          {t('signOut')}
        </Button>
      </form>
    </div>
  );
}
