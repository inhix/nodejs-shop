import createMiddleware from 'next-intl/middleware';
import type { NextRequest, NextResponse } from 'next/server';

import { getConfig } from './config';
import { routing } from './i18n/routing';
import { contentSecurityPolicy } from './security-headers';

/**
 * Locale routing (ADR 0025). `/catalog` renders `[locale]=uk` and `/en/catalog` renders English;
 * `/uk/catalog` redirects to `/catalog`, so each page has one URL per language.
 */
const routeLocale = createMiddleware(routing);

/**
 * The page's CSP, built per request from runtime config so one image serves every environment
 * (ADR 0008, Amendments). It replaces the default from `next.config.ts`; the other security
 * headers come from there.
 */
export function withContentSecurityPolicy(response: NextResponse): NextResponse {
  response.headers.set(
    'Content-Security-Policy',
    contentSecurityPolicy({
      development: process.env.NODE_ENV === 'development',
      assetsBaseUrl: getConfig().ASSETS_BASE_URL,
    }),
  );
  return response;
}

export function proxy(request: NextRequest): NextResponse {
  return withContentSecurityPolicy(routeLocale(request));
}

export const config = {
  // Everything except Next's own files, files with an extension (favicon.ico, robots.txt) and
  // the health checks, which must answer without locale handling.
  matcher: '/((?!_next/|_vercel/|health/|.*\\..*).*)',
};
