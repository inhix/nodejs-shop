'use client';

import { useTranslations } from 'next-intl';

import { Link, usePathname } from '../i18n/navigation';

const ITEMS = [
  ['/account', 'overview'],
  ['/account/orders', 'orders'],
  ['/account/password', 'password'],
  ['/account/devices', 'devices'],
] as const;

/** The account's menu (#336, decision 1): beside the page, above it on phones. */
export function AccountNav() {
  const t = useTranslations('Account.nav');
  const pathname = usePathname();
  return (
    <nav aria-label={t('label')}>
      <ul className="flex flex-wrap gap-x-4 gap-y-2 md:flex-col md:gap-1">
        {ITEMS.map(([href, key]) => {
          const current = pathname === href;
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={current ? 'page' : undefined}
                className={
                  current
                    ? 'font-semibold underline underline-offset-4'
                    : 'text-muted-foreground hover:text-foreground'
                }
              >
                {t(key)}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
