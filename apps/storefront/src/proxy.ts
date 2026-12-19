import createMiddleware from 'next-intl/middleware';

import { routing } from './i18n/routing';

/**
 * Locale routing (ADR 0025). `/catalog` renders `[locale]=uk` and `/en/catalog` renders English;
 * `/uk/catalog` redirects to `/catalog`, so each page has one URL per language.
 */
export const proxy = createMiddleware(routing);

export const config = {
  // Everything except Next's own files, files with an extension (favicon.ico, robots.txt) and
  // the health checks, which must answer without locale handling.
  matcher: '/((?!_next/|_vercel/|health/|.*\\..*).*)',
};
