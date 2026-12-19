import createMiddleware from 'next-intl/middleware';
import type { NextRequest, NextResponse } from 'next/server';

import { routing } from './i18n/routing';
import { refreshSession } from './session/session-refresh';

const localeRouting = createMiddleware(routing);

/**
 * Locale routing (ADR 0025). `/catalog` renders `[locale]=uk` and `/en/catalog` renders English;
 * `/uk/catalog` redirects to `/catalog`, so each page has one URL per language. Then the
 * session cookie follows the API session's sliding expiry (ADR 0012): server components cannot
 * write cookies, the proxy can.
 */
export async function proxy(request: NextRequest): Promise<NextResponse> {
  const response = localeRouting(request);
  await refreshSession(request, response);
  return response;
}

export const config = {
  // Everything except Next's own files, files with an extension (favicon.ico, robots.txt) and
  // the health checks, which must answer without locale handling.
  matcher: '/((?!_next/|_vercel/|health/|.*\\..*).*)',
};
