import { refreshSession } from '@shop/next-session/session-refresh';
import createMiddleware from 'next-intl/middleware';
import type { NextRequest, NextResponse } from 'next/server';

import { getConfig, mediaOrigin } from './config';
import { routing } from './i18n/routing';
import { contentSecurityPolicy } from './security/content-security-policy';

const localeRouting = createMiddleware(routing);

let pagePolicy: string | undefined;

/**
 * The pages' Content-Security-Policy: `next.config.ts`'s baseline plus the media origin, which
 * comes from the environment at run time, so one build serves every environment (ADR 0027).
 */
export function pageContentSecurityPolicy(): string {
  pagePolicy ??= contentSecurityPolicy({
    development: process.env.NODE_ENV === 'development',
    imageOrigins: [mediaOrigin(getConfig())],
    formActionOrigins: getConfig().PAYMENT_FORM_ORIGINS,
  });
  return pagePolicy;
}

/**
 * Locale routing (ADR 0025). `/catalog` renders `[locale]=uk` and `/en/catalog` renders English;
 * `/uk/catalog` redirects to `/catalog`, so each page has one URL per language. Then the
 * session cookie follows the API session's sliding expiry (ADR 0012): server components cannot
 * write cookies, the proxy can. Last, pages get their Content-Security-Policy, which replaces
 * the baseline from `next.config.ts` (ADR 0027), and `X-Robots-Tag: noindex` while the shop is
 * not indexable (#338).
 */
export async function proxy(request: NextRequest): Promise<NextResponse> {
  const response = localeRouting(request);
  await refreshSession(request, response, getConfig().API_URL);
  response.headers.set('content-security-policy', pageContentSecurityPolicy());
  // Out of search results unless the shop is switched to indexable (#338, decision 5):
  // local development and the demo. `robots.txt` says the same to crawlers that read it.
  if (!getConfig().STOREFRONT_INDEXABLE) response.headers.set('x-robots-tag', 'noindex, nofollow');
  return response;
}

export const config = {
  // Everything except Next's own files, files with an extension (favicon.ico, robots.txt), the
  // health checks and the route handlers under /api (the checkout's search, #326), which must
  // answer without locale handling.
  matcher: '/((?!_next/|_vercel/|health/|api/|.*\\..*).*)',
};
