import 'server-only';
import { secretTokenSchema } from '@shop/contracts';
import type { Session } from '@shop/contracts';
import { cookies } from 'next/headers.js';
import { cache } from 'react';

import { clearedSessionCookies, SESSION_COOKIE, sessionCookies } from './session-cookie.js';
import type { CookieWrite } from './session-cookie.js';

/** Set once the API answered `session_expired` in this request; React scopes it per request. */
const requestSession = cache((): { expired: boolean } => ({ expired: false }));

/**
 * The session token of the request being handled, or `undefined` for a guest. A cookie that does
 * not look like a token (43 base64url characters) is treated as absent, as the API does.
 */
export async function getSessionToken(): Promise<string | undefined> {
  if (requestSession().expired) return undefined;
  const parsed = secretTokenSchema.safeParse((await cookies()).get(SESSION_COOKIE)?.value);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Keeps the session the API returned from login, registration or a password change. The
 * cookie's Max-Age ends with the session (rounded down), so it never outlives it; the proxy
 * moves it on as the API extends the session (`session-refresh.ts`). Only in a server action or
 * route handler: server components cannot set cookies.
 */
export async function setSession(
  { token, expiresAt }: Pick<Session, 'token' | 'expiresAt'>,
  now: Date = new Date(),
): Promise<void> {
  if (!secretTokenSchema.safeParse(token).success) {
    // Never the value: it is a credential.
    throw new Error('The API returned a session token in an unexpected format');
  }
  await write(sessionCookies(token, { expiresAt }, now));
}

/** Removes the session cookies (sign-out, or a session the API no longer accepts). */
export async function clearSession(): Promise<void> {
  await write(clearedSessionCookies());
}

async function write(writes: readonly CookieWrite[]): Promise<void> {
  const jar = await cookies();
  for (const { name, value, options } of writes) jar.set(name, value, options);
}

/**
 * Called when the API answers `session_expired`: the rest of this request goes on as a guest,
 * and the cookie is removed where Next.js lets us write cookies (server actions, route
 * handlers). While a server component renders, cookies are read-only and setting one throws;
 * the stale cookie then stays until the next server action, the proxy's next session check
 * (`session-refresh.ts`) or its Max-Age, and each render in between costs one extra API call.
 * Nothing is lost by that: the API never accepts the token again.
 */
export async function dropExpiredSession(): Promise<void> {
  requestSession().expired = true;
  try {
    await clearSession();
  } catch {
    // Read-only cookies during rendering (see above); not an error.
  }
}
