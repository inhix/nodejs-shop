import type { Locale } from '@shop/contracts';
import { defineRouting } from 'next-intl/routing';

/**
 * Locale routing (ADR 0025): Ukrainian at `/`, English under `/en`, Russian under `/ru`. The URL alone decides the
 * language: no redirect by `Accept-Language` and no locale cookie, so every URL shows the same
 * page to every visitor and crawler.
 *
 * The locales repeat `LOCALES` from @shop/contracts (a test keeps them equal) rather than import
 * it: client components import this file, and the contracts entry point would bring Zod along.
 */
export const routing = defineRouting({
  locales: ['uk', 'en', 'ru'] satisfies Locale[],
  defaultLocale: 'uk',
  localePrefix: 'as-needed',
  localeDetection: false,
  localeCookie: false,
  // The language alternates are `<link rel="alternate">` tags built from `STOREFRONT_URL`
  // (#338): one source, never the request's host (ADR 0025, Amendments).
  alternateLinks: false,
});
