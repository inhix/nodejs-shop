'use client';

import { Button } from '@shop/ui';
import { useLocale, useTranslations } from 'next-intl';

import { Link, usePathname } from '../i18n/navigation';
import { signOut } from './auth-actions';

const ITEMS = [
  ['/account', 'overview'],
  ['/account/orders', 'orders'],
  ['/account/profile', 'profile'],
  ['/account/password', 'password'],
  ['/account/devices', 'devices'],
] as const;

/**
 * The account's menu (#336, decision 1): beside the page, above it on phones. It ends with
 * signing out, which left the header in #349 (decision 4).
 */
export function AccountNav() {
  const t = useTranslations('Account');
  const locale = useLocale();
  const pathname = usePathname();
  return (
    <div className="flex flex-col gap-4">
      <nav aria-label={t('nav.label')}>
        <ul className="flex flex-wrap gap-x-5 gap-y-2 text-[0.9375rem] md:flex-col md:gap-0">
          {ITEMS.map(([href, key]) => {
            const current = pathname === href;
            return (
              <li key={href}>
                <Link
                  href={href}
                  aria-current={current ? 'page' : undefined}
                  // As the catalog's categories (#363): the current page bold in red.
                  className={
                    current
                      ? 'block font-semibold text-primary md:py-1.5'
                      : 'block underline-offset-4 hover:underline md:py-1.5'
                  }
                >
                  {t(`nav.${key}`)}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      <form action={signOut}>
        <input type="hidden" name="locale" value={locale} />
        <Button type="submit" variant="outline" className="h-11 px-5">
          {t('signOut')}
        </Button>
      </form>
    </div>
  );
}
