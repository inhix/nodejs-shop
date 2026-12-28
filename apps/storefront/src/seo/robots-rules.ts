import { SHOP_LOCALES } from '@shop/contracts';
import type { MetadataRoute } from 'next';

import { localizedPath } from './site-urls';

/** Personal pages and forms: never in search results (#338, decision 4). */
export const PRIVATE_PATHS = [
  '/account',
  '/cart',
  '/checkout',
  '/orders',
  '/login',
  '/register',
  '/reset-password',
  '/verify-email',
] as const;

/**
 * `robots.txt` (#338): everything disallowed until the shop is indexable (decision 5);
 * otherwise everything but the personal pages in every language and the route handlers, with
 * the sitemap's address.
 */
export function robotsRules(origin: string, indexable: boolean): MetadataRoute.Robots {
  if (!indexable) return { rules: { userAgent: '*', disallow: '/' } };
  const disallow = [
    '/api/',
    ...PRIVATE_PATHS.flatMap((path) => SHOP_LOCALES.map((locale) => localizedPath(path, locale))),
  ];
  return {
    rules: { userAgent: '*', allow: '/', disallow },
    sitemap: `${origin}/sitemap.xml`,
  };
}
