'use client';

import { buttonVariants } from '@shop/ui';
import { UserRound } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useSyncExternalStore } from 'react';

import { Link, usePathname } from '../i18n/navigation';
import { readSignedIn, subscribeToCookieHints, unknownOnServer } from '../site/cookie-hints';

/**
 * The header's account link (#314, decision 2), from the `__Host-signed-in` hint read in the browser so
 * cached pages stay cached. The server, and a browser without scripts, render a link to the
 * account page, which sends a guest on to sign in. Then guests get "Увійти", which returns them
 * to this page (`?next=`), and customers "Мій кабінет". Below 1024 px only the icon shows; the
 * text stays as the link's name. Signing out is in the account menu and the phone menu (#349).
 */
export function AccountLink() {
  const t = useTranslations('Header');
  const pathname = usePathname();
  const signedIn = useSyncExternalStore(subscribeToCookieHints, readSignedIn, unknownOnServer);
  const style = buttonVariants({ variant: 'ghost', className: 'h-10 px-2 lg:px-2.5' });

  if (signedIn === null) {
    return (
      <Link href="/account" className={style} aria-label={t('account')}>
        <UserRound aria-hidden="true" className="size-5" />
      </Link>
    );
  }
  if (!signedIn) {
    const next = pathname === '/login' || pathname === '/register' ? undefined : pathname;
    return (
      <Link
        href={{ pathname: '/login', query: next === undefined ? {} : { next } }}
        className={style}
      >
        <UserRound aria-hidden="true" className="size-5 lg:hidden" />
        <span className="max-lg:sr-only">{t('signIn')}</span>
      </Link>
    );
  }
  return (
    <Link href="/account" className={style}>
      <UserRound aria-hidden="true" className="size-5 lg:hidden" />
      <span className="max-lg:sr-only">{t('account')}</span>
    </Link>
  );
}
