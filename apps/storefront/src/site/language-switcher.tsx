'use client';

import { buttonVariants } from '@shop/ui';
import type { Locale } from 'next-intl';
import { useLocale, useTranslations } from 'next-intl';
import NextLink from 'next/link';

import { getPathname, usePathname } from '../i18n/navigation';
import { routing } from '../i18n/routing';

/** Each language's own name: a reader looks for their language in their language. */
const NATIVE_NAMES: Record<Locale, string> = { uk: 'Українська', en: 'English' };

/**
 * Links to the current page in each language. The query string is not kept yet.
 *
 * A plain `next/link` to the canonical URL: next-intl's `Link` with a `locale` always adds the
 * prefix (`/uk/...`) for its locale cookie, which this app does not use, and `/uk/...` would only
 * redirect to the unprefixed URL.
 */
export function LanguageSwitcher() {
  const t = useTranslations('Header');
  const current = useLocale();
  const pathname = usePathname();
  return (
    <nav aria-label={t('language')}>
      <ul className="flex gap-1">
        {routing.locales.map((locale) => (
          <li key={locale}>
            <NextLink
              href={getPathname({ href: pathname, locale })}
              lang={locale}
              hrefLang={locale}
              aria-current={locale === current ? 'true' : undefined}
              className={buttonVariants({
                variant: locale === current ? 'secondary' : 'ghost',
                size: 'sm',
              })}
            >
              {NATIVE_NAMES[locale]}
            </NextLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
