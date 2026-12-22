import { getSessionToken } from '@shop/next-session/session';
import { Alert, AlertDescription } from '@shop/ui';
import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';

import { SignInForm } from '../../../account/auth-forms';
import { safeNextPath } from '../../../account/next-path';
import { Link } from '../../../i18n/navigation';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations({ locale: await getLocale(), namespace: 'Auth' });
  return { title: t('signInTitle'), robots: { index: false, follow: false } };
}

/**
 * Sign in (#314). Rendered per request: it reads `?next=` and the session cookie. A visitor who
 * already has a session sees a note, never a redirect: a session the API no longer accepts
 * would otherwise bounce between this page and the account page.
 */
export default async function SignInPage({ searchParams }: PageProps<'/[locale]/login'>) {
  const t = await getTranslations('Auth');
  const query = await searchParams;
  const next = safeNextPath(query.next);
  // After a password reset (#316): every session ended, sign in with the new password.
  const afterReset = query.reset === '1';
  const hasSession = (await getSessionToken()) !== undefined;
  return (
    <div className="mx-auto flex w-full max-w-sm flex-col gap-6">
      <h1 className="text-[2.75rem] leading-tight font-semibold max-md:text-[2rem]">
        {t('signInTitle')}
      </h1>
      {afterReset && (
        <Alert role="status">
          <AlertDescription>{t('resetDone')}</AlertDescription>
        </Alert>
      )}
      {hasSession && !afterReset && (
        <p className="text-sm">
          {t('alreadySignedIn')}{' '}
          <Link href="/account" className="font-medium underline underline-offset-4">
            {t('toAccount')}
          </Link>
        </p>
      )}
      <SignInForm next={next} />
    </div>
  );
}
