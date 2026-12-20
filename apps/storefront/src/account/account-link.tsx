'use client';

import { Button, buttonVariants } from '@shop/ui';
import { LogOut, UserRound } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useSyncExternalStore } from 'react';

import { Link, usePathname } from '../i18n/navigation';
import { readSignedIn, subscribeToCookieHints, unknownOnServer } from '../site/cookie-hints';
import { signOut } from './auth-actions';

/**
 * The header's account part (#314, decision 2), from the `signed-in` hint read in the browser so
 * cached pages stay cached. The server, and a browser without scripts, render one link to the
 * account page, which sends a guest on to sign in. Then guests get "Увійти", which returns
 * them to this page (`?next=`), and customers "Мій кабінет" and "Вийти".
 */
export function AccountLink() {
  const t = useTranslations('Header');
  const locale = useLocale();
  const pathname = usePathname();
  const signedIn = useSyncExternalStore(subscribeToCookieHints, readSignedIn, unknownOnServer);
  const ghost = buttonVariants({ variant: 'ghost', size: 'sm' });

  if (signedIn === null) {
    return (
      <Link href="/account" className={ghost} aria-label={t('account')}>
        <UserRound aria-hidden="true" />
      </Link>
    );
  }
  if (!signedIn) {
    const next = pathname === '/login' || pathname === '/register' ? undefined : pathname;
    return (
      <Link
        href={{ pathname: '/login', query: next === undefined ? {} : { next } }}
        className={ghost}
      >
        <UserRound aria-hidden="true" />
        {t('signIn')}
      </Link>
    );
  }
  return (
    <>
      <Link href="/account" className={ghost}>
        <UserRound aria-hidden="true" />
        {t('account')}
      </Link>
      <form action={signOut}>
        <input type="hidden" name="locale" value={locale} />
        <Button type="submit" variant="ghost" size="sm" aria-label={t('signOut')}>
          <LogOut aria-hidden="true" />
        </Button>
      </form>
    </>
  );
}
