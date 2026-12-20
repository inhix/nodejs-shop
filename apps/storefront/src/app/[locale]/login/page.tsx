import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';

import { SignInForm } from '../../../account/auth-forms';
import { safeNextPath } from '../../../account/next-path';
import { Link } from '../../../i18n/navigation';
import { getSessionToken } from '../../../session/session';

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
  const next = safeNextPath((await searchParams).next);
  const hasSession = (await getSessionToken()) !== undefined;
  return (
    <div className="mx-auto flex w-full max-w-sm flex-col gap-6">
      <h1 className="text-3xl font-semibold">{t('signInTitle')}</h1>
      {hasSession && (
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
