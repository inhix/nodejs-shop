import type { ShopLocale as Locale } from '@shop/contracts';
import { hasLocale } from 'next-intl';

import { routing } from './routing';

/** A language from outside (a route's parameter, next-intl's own string); Ukrainian for any other. */
export function siteLocale(locale: unknown): Locale {
  return hasLocale(routing.locales, locale) ? locale : routing.defaultLocale;
}

/** The language an address asks for (ADR 0025): Ukrainian has no prefix. */
export function localeInPath(pathname: string): Locale {
  return siteLocale(decoded(pathname.split('/')[1] ?? ''));
}

/** As Next.js finds the page: `/%65n/catalog` is `/en/catalog`. */
function decoded(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}
