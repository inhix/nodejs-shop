import 'server-only';
import { clientIpHeaders, createApiClient } from '@shop/api-client';
import { currentSessionSchema, problemDetailsSchema, secretTokenSchema } from '@shop/contracts';
import type { NextRequest, NextResponse } from 'next/server.js';

import {
  checkLaterCookie,
  clearedSessionCookies,
  readSessionCheck,
  refreshedSessionCookies,
  SESSION_CHECK_COOKIE,
  SESSION_COOKIE,
} from './session-cookie.js';
import type { CookieWrite, SessionCheck } from './session-cookie.js';
import { SESSION_EXPIRED_CODE } from './session-fetch.js';

/** A page view waits at most this long for the API; after that it goes on and retries later. */
export const CHECK_TIMEOUT_MS = 2000;

/**
 * A response that writes the session cookie carries the customer's token, so no shared cache
 * (CDN, reverse proxy) may store it, even on a page Next.js would otherwise send as cacheable
 * (prerendered or ISR). Next.js keeps a Cache-Control the proxy has set.
 */
export const NO_STORE = 'private, no-store';

/**
 * Only reads are checked. A server action (POST) may sign in or out and write the session cookie
 * itself; refreshing there would put the token this request started with into the same response,
 * and whichever Set-Cookie came last would win.
 */
const CHECKED_METHODS = new Set(['GET', 'HEAD']);

/**
 * Keeps the session cookie's Max-Age in step with the API session, whose expiry slides with use
 * (ADR 0012). Runs in the proxy, one of the few places Next.js lets us write cookies, but only
 * asks the API (`GET /me`, which also counts as use) once the check cookie says the expiry may
 * have moved: about every 15 days for a customer, every hour for staff, and once more a minute
 * after a check that wrote the session cookie. Every other request reads two cookies and nothing
 * more.
 *
 * Errors never stop the page: the API down or slow only pushes the check a minute later.
 * `apiUrl` is the app's server-only `API_URL`.
 */
export async function refreshSession(
  request: NextRequest,
  response: NextResponse,
  apiUrl: string,
  now: Date = new Date(),
): Promise<void> {
  if (!CHECKED_METHODS.has(request.method)) return;
  const token = secretTokenSchema.safeParse(request.cookies.get(SESSION_COOKIE)?.value);
  if (!token.success) return;
  const last = readSessionCheck(request.cookies.get(SESSION_CHECK_COOKIE)?.value);
  // No check cookie (a session from before it existed) or a malformed one: check now.
  if (last !== undefined && now.getTime() < last.checkAt * 1000) return;

  const writes = await check(apiUrl, token.data, request.headers, last, now);
  for (const { name, value, options } of writes) {
    response.cookies.set(name, value, options);
  }
  response.headers.set('cache-control', NO_STORE);
}

async function check(
  apiUrl: string,
  token: string,
  incoming: Headers,
  last: SessionCheck | undefined,
  now: Date,
): Promise<CookieWrite[]> {
  const api = createApiClient({
    baseUrl: apiUrl,
    headers: { ...clientIpHeaders(incoming), authorization: `Bearer ${token}` },
  });
  try {
    const { data, error } = await api.GET('/me', {
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    const session = currentSessionSchema.safeParse(data?.session);
    if (session.success) return refreshedSessionCookies(token, session.data, now, last);
    if (problemDetailsSchema.safeParse(error).data?.code === SESSION_EXPIRED_CODE) {
      return clearedSessionCookies();
    }
  } catch {
    // The API is unreachable or too slow: try again later (below).
  }
  return [checkLaterCookie(now)];
}
