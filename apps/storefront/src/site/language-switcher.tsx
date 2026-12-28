'use client';

import { cn } from '@shop/ui';
import type { Locale } from 'next-intl';
import { useLocale, useTranslations } from 'next-intl';
import NextLink from 'next/link';

import { getPathname, usePathname } from '../i18n/navigation';

/** Each language's own name: a reader looks for their language in their language. */
const NATIVE_NAMES: Record<Locale, string> = {
  uk: 'Українська',
  en: 'English',
  ru: 'Русский',
};

/**
 * Links to the current page in each language that is on (#729), in the footer and the phone menu
 * (#349); none when there is only one. The query string is not kept yet.
 *
 * A plain `next/link` to the canonical URL: next-intl's `Link` with a `locale` always adds the
 * prefix (`/uk/...`) for its locale cookie, which this app does not use, and `/uk/...` would only
 * redirect to the unprefixed URL.
 */
export function LanguageSwitcher({
  languages,
  className,
}: {
  languages: readonly Locale[];
  className?: string;
}) {
  const t = useTranslations('Header');
  const current = useLocale();
  const pathname = usePathname();
  if (languages.length < 2) return null;
  return (
    <nav aria-label={t('language')} className={className}>
      <ul className="flex flex-wrap gap-x-4 gap-y-2">
        {languages.map((locale) => (
          <li key={locale}>
            <NextLink
              href={getPathname({ href: pathname, locale })}
              lang={locale}
              hrefLang={locale}
              aria-current={locale === current ? 'true' : undefined}
              className={cn(
                'underline-offset-4 hover:text-foreground hover:underline',
                locale === current && 'font-semibold text-foreground underline',
              )}
            >
              {NATIVE_NAMES[locale]}
            </NextLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
