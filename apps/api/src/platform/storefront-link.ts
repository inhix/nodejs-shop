import { DEFAULT_LOCALE } from '@shop/contracts';
import type { Locale } from '@shop/contracts';

/**
 * A storefront page's address in a language (ADR 0025, #310): the default language has no
 * prefix, any other is under `/{locale}`, so a link opens the page in the language the customer
 * ordered or registered in. `base` is `STOREFRONT_URL`, which config keeps without a trailing
 * slash; `path` is the page's unprefixed path and may carry a `?query` or a `#fragment`.
 */
export function storefrontLink(base: string, locale: Locale, path: `/${string}`): string {
  const prefix = locale === DEFAULT_LOCALE ? '' : `/${locale}`;
  return `${base}${prefix}${path}`;
}
