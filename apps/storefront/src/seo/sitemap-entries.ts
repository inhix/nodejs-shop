import type { Category, Locale, ProductSummary } from '@shop/contracts';
import type { MetadataRoute } from 'next';

import { LEGAL_PAGES } from '../legal/legal-text';
import { pageAlternates } from './site-urls';

/**
 * The sitemap's entries (#338, decision 6): the home page, the catalog, the info and legal pages
 * (#340), every category and
 * every product, each in every language that is on, with its alternates. Products have no change date in
 * the API, so there is no `lastModified`. One file holds up to 50,000 addresses; past that it
 * needs splitting (`generateSitemaps`).
 */
export function sitemapEntries(
  origin: string,
  categories: readonly Pick<Category, 'slug'>[],
  products: readonly Pick<ProductSummary, 'slug'>[],
  shown: readonly Locale[],
): MetadataRoute.Sitemap {
  const paths: `/${string}`[] = [
    '/',
    '/catalog',
    ...LEGAL_PAGES.map((page) => `/${page}` as const),
    ...categories.map((category) => `/catalog/${category.slug}` as const),
    ...products.map((product) => `/product/${product.slug}` as const),
  ];
  return paths.flatMap((path) =>
    shown.map((locale) => {
      const { canonical, languages } = pageAlternates(origin, path, locale, shown);
      return { url: canonical, alternates: { languages: { ...languages } } };
    }),
  );
}
