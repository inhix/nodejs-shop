import type { Locale, ProductSummary, StoreCategory } from '@shop/contracts';
import type { MetadataRoute } from 'next';

import { LEGAL_PAGES } from '../legal/legal-text';
import { pageAlternates } from './site-urls';

/**
 * The sitemap's entries (#338, decision 6): the home page, the catalog, the info and legal pages
 * (#340), every category and
 * every product, each in every language that is on and that it is translated into (#729), with its
 * alternates. Products have no change date in
 * the API, so there is no `lastModified`. One file holds up to 50,000 addresses; past that it
 * needs splitting (`generateSitemaps`).
 */
export function sitemapEntries(
  origin: string,
  categories: readonly Pick<StoreCategory, 'slug' | 'languages'>[],
  products: readonly Pick<ProductSummary, 'slug' | 'languages'>[],
  shown: readonly Locale[],
  /** The languages of the front page and the footer's pages, by address (#734). */
  pages: ReadonlyMap<string, readonly Locale[]> = new Map(),
): MetadataRoute.Sitemap {
  const entries = (path: `/${string}`, translated: readonly Locale[] = shown) => {
    const offered = shown.filter((locale) => translated.includes(locale));
    return offered.map((locale) => {
      const { canonical, languages } = pageAlternates(origin, path, locale, offered);
      return { url: canonical, alternates: { languages: { ...languages } } };
    });
  };
  return [
    ...(['/', '/catalog', ...LEGAL_PAGES.map((page) => `/${page}` as const)] as const).flatMap(
      (path) => entries(path, pages.get(path)),
    ),
    ...categories.flatMap(({ slug, languages }) => entries(`/catalog/${slug}`, languages)),
    ...products.flatMap(({ slug, languages }) => entries(`/product/${slug}`, languages)),
  ];
}
