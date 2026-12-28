import { refreshSession } from '@shop/next-session/session-refresh';
import createMiddleware from 'next-intl/middleware';
import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

import { getConfig, mediaOrigin } from './config';
import { MESSAGES } from './i18n/messages';
import { routing } from './i18n/routing';
import { localeInPath } from './i18n/site-locale';
import { languageOffPath } from './languages/language-gate';
import { NO_PRODUCT_SLUG, productGate } from './product/product-gate';
import { withPageQuery } from './page-query';
import { reportError } from './report-error';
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
 * `/uk/catalog` redirects to `/catalog`, so each page has one URL per language. Before that, a page
 * in a language that is turned off leads to the Ukrainian one (#729). Then a
 * product address not seen before is looked up for the visitor who asks (#586). Then the
 * session cookie follows the API session's sliding expiry (ADR 0012): server components cannot
 * write cookies, the proxy can. Last, pages get their Content-Security-Policy, which replaces
 * the baseline from `next.config.ts` (ADR 0027), and `X-Robots-Tag: noindex` while the shop is
 * not indexable (#338).
 */
export async function proxy(request: NextRequest): Promise<NextResponse> {
  try {
    return await answer(request);
  } catch (error) {
    // Next.js tells `onRequestError` about pages only (#686 C1).
    reportError({ error, text: 'The proxy failed', tags: { kind: 'proxy' } });
    throw error;
  }
}

async function answer(request: NextRequest): Promise<NextResponse> {
  const ukrainian = await languageOffPath(request.nextUrl.pathname);
  let response =
    ukrainian === undefined
      ? localeRouting(withPageQuery(request))
      : languageOff(request, ukrainian);
  // A redirect asks again under the address it leads to.
  if (!response.headers.has('location')) {
    const gate = await productGate(request.nextUrl.pathname, request.headers);
    if ('retryAfter' in gate) return tooManyRequests(request, gate.retryAfter);
    if ('movedTo' in gate) response = productMoved(request, gate.movedTo);
    else if (!gate.open) response = productNotFound(request, response);
  }
  await refreshSession(request, response, getConfig().API_URL);
  response.headers.set('content-security-policy', pageContentSecurityPolicy());
  // Out of search results unless the shop is switched to indexable (#338, decision 5):
  // local development and the demo. `robots.txt` says the same to crawlers that read it.
  if (!getConfig().STOREFRONT_INDEXABLE) response.headers.set('x-robots-tag', 'noindex, nofollow');
  return response;
}

/** For now only: the language may be turned on again. */
function languageOff(request: NextRequest, path: string): NextResponse {
  const url = request.nextUrl.clone();
  url.pathname = path;
  return NextResponse.redirect(url, { status: 307, headers: { 'cache-control': 'no-store' } });
}

/**
 * A former address leads to the product's current one, its query kept (#626). Permanent for search
 * engines, but never stored: a browser that kept it would loop once the address is changed back.
 */
function productMoved(request: NextRequest, path: string): NextResponse {
  const url = request.nextUrl.clone();
  url.pathname = path;
  return NextResponse.redirect(url, { status: 308, headers: { 'cache-control': 'no-store' } });
}

/**
 * The page of a product that cannot exist, which is the 404 (`getProduct`), with the address in the
 * browser unchanged. Keeps what locale routing told the page.
 */
function productNotFound(request: NextRequest, routed: NextResponse): NextResponse {
  const url = request.nextUrl.clone();
  url.pathname = `/${localeInPath(request.nextUrl.pathname)}/product/${NO_PRODUCT_SLUG}`;
  const headers = new Headers(routed.headers);
  headers.delete('x-middleware-next');
  return NextResponse.rewrite(url, { headers });
}

/** Plain text: rendering a page costs more than this visitor should get now. */
async function tooManyRequests(request: NextRequest, retryAfter: string): Promise<NextResponse> {
  const locale = localeInPath(request.nextUrl.pathname);
  const messages = await MESSAGES[locale]();
  return new NextResponse(messages.Catalog.errors.rateLimited, {
    status: 429,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'content-language': locale,
      'retry-after': retryAfter,
      'cache-control': 'no-store',
    },
  });
}

export const config = {
  // Everything except Next's own files, files with an extension (favicon.ico, robots.txt), the
  // health checks and the route handlers under /api (the checkout's search, #326), which must
  // answer without locale handling.
  matcher: '/((?!_next/|_vercel/|health/|api/|.*\\..*).*)',
};
