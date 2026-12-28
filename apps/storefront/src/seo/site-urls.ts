import { DEFAULT_LOCALE } from '@shop/contracts';
import type { Locale } from '@shop/contracts';

/** A page's path in a language (ADR 0025): Ukrainian without a prefix, the others under `/en` etc. */
export function localizedPath(path: `/${string}`, locale: Locale): string {
  if (locale === DEFAULT_LOCALE) return path;
  return path === '/' ? `/${locale}` : `/${locale}${path}`;
}

/** A page's canonical address and its language alternates, for Next.js' `alternates`. */
export interface PageAlternates {
  readonly canonical: string;
  readonly languages: Readonly<Partial<Record<Locale | 'x-default', string>>>;
}

/**
 * The canonical address of a page in `locale`, and its address in each of `languages`, those that
 * are on (#338, decision 3; #729); `x-default` is the Ukrainian one, the shop's main language.
 * `origin` is `STOREFRONT_URL`, never the request's host.
 */
export function pageAlternates(
  origin: string,
  path: `/${string}`,
  locale: Locale,
  languages: readonly Locale[],
): PageAlternates {
  const address = (language: Locale) => origin + localizedPath(path, language);
  return {
    canonical: address(locale),
    languages: {
      ...Object.fromEntries(languages.map((language) => [language, address(language)])),
      'x-default': address(DEFAULT_LOCALE),
    },
  };
}
