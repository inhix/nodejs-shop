import type { Locale } from '@shop/contracts';

/** A page's path in a language (ADR 0025): Ukrainian without a prefix, English under `/en`. */
export function localizedPath(path: `/${string}`, locale: Locale): string {
  if (locale === 'uk') return path;
  return path === '/' ? '/en' : `/en${path}`;
}

/** A page's canonical address and its language alternates, for Next.js' `alternates`. */
export interface PageAlternates {
  readonly canonical: string;
  readonly languages: Readonly<Record<'uk' | 'en' | 'x-default', string>>;
}

/**
 * The canonical address of a page in `locale`, and its address in each language (#338,
 * decision 3); `x-default` is the Ukrainian one, the shop's main language. `origin` is
 * `STOREFRONT_URL`, never the request's host.
 */
export function pageAlternates(origin: string, path: `/${string}`, locale: Locale): PageAlternates {
  const uk = origin + localizedPath(path, 'uk');
  const en = origin + localizedPath(path, 'en');
  return { canonical: locale === 'uk' ? uk : en, languages: { uk, en, 'x-default': uk } };
}
