import { secretTokenSchema } from '@shop/contracts';
import { SESSION_COOKIE } from '@shop/next-session/session-cookie';
import { refreshSession } from '@shop/next-session/session-refresh';
import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

import { getConfig, imageOrigins } from './config';
import { reportError } from './report-error';
import { contentSecurityPolicy } from './security/content-security-policy';
import { HAD_SESSION_COOKIE } from './staff/session-hint';

/** The pages anyone may open; every other page needs a staff session. */
const PUBLIC_PAGES: ReadonlySet<string> = new Set(['/login', '/no-access']);

let pagePolicy: string | undefined;

/** `next.config.ts`'s baseline plus the image origins, which come from the environment (#444). */
function pageContentSecurityPolicy(): string {
  pagePolicy ??= contentSecurityPolicy({
    development: process.env.NODE_ENV === 'development',
    ...imageOrigins(getConfig()),
  });
  return pagePolicy;
}

/**
 * Staff only (#324). A request for a staff page without a session cookie goes to
 * `/login?next=<path>`, with `expired=1` when this browser had a session that has since ended;
 * only the cookie is read here, never the API, so prefetches stay cheap. Whether the session is
 * still valid and belongs to staff is the pages' check (`requireStaff`), and the API decides
 * every call anyway. Then the session cookie follows the API session's sliding expiry
 * (ADR 0012), and pages get their Content-Security-Policy (ADR 0027), as in the storefront.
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
  const { pathname, search } = request.nextUrl;
  const signedIn = secretTokenSchema.safeParse(request.cookies.get(SESSION_COOKIE)?.value).success;
  if (!signedIn && !PUBLIC_PAGES.has(pathname)) {
    const login = new URL('/login', request.url);
    if (pathname !== '/' || search !== '') login.searchParams.set('next', `${pathname}${search}`);
    if (request.cookies.get(HAD_SESSION_COOKIE)?.value === '1') {
      login.searchParams.set('expired', '1');
    }
    return NextResponse.redirect(login);
  }
  const response = NextResponse.next();
  await refreshSession(request, response, getConfig().API_URL);
  response.headers.set('content-security-policy', pageContentSecurityPolicy());
  return response;
}

export const config = {
  // Everything except Next's own files, files with an extension (favicon.ico, robots.txt) and
  // the health checks, which answer without a session.
  matcher: '/((?!_next/|_vercel/|health/|.*\\..*).*)',
};
