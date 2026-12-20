import type { CurrentSession } from '@shop/contracts';

/** The API session token, kept by this server only and never readable by page scripts (ADR 0012). */
export const SESSION_COOKIE = '__Host-session';

/**
 * When the proxy should next ask the API how long the session lasts (`session-refresh.ts`), in
 * Unix seconds. Not a secret: a client that changes it only ends its own cookie early or makes
 * its own page views slower.
 */
export const SESSION_CHECK_COOKIE = '__Host-session-check';

/**
 * Whether this browser is signed in, for the header (#314, ADR 0028 Amendments). Readable by
 * page scripts on purpose, so cached pages stay cached; only `1`, no name or ID, and never
 * trusted: who is signed in is always the session cookie's business. Written and cleared with
 * the session cookies, so it ends when they do.
 */
export const SIGNED_IN_COOKIE = 'signed-in';

// `__Host-`: Secure, Path=/ and no Domain, or browsers refuse the cookie. Deleting it needs the
// same attributes, so `cookies().delete()` (which sends no `Secure`) would be refused too.
const cookieAttributes = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' } as const;

/** What the API reports about a session: login answers `expiresAt` only, `GET /me` both. */
type ReportedExpiry = Pick<CurrentSession, 'expiresAt'> &
  Partial<Pick<CurrentSession, 'absoluteExpiresAt'>>;

/** One `Set-Cookie`, in the shape both `cookies().set()` and `NextResponse.cookies.set()` take. */
export interface CookieWrite {
  readonly name: string;
  readonly value: string;
  readonly options: {
    /** `false` only for a cookie page scripts must read (the cart count, ADR 0028). */
    readonly httpOnly: boolean;
    readonly secure: true;
    readonly sameSite: 'lax';
    readonly path: '/';
    readonly maxAge: number;
  };
}

/**
 * The cookies that keep a session until `expiresAt` (Max-Age rounded down, so they never
 * outlive it) and say when to check its expiry again; both cleared if it has already ended.
 */
export function sessionCookies(token: string, session: ReportedExpiry, now: Date): CookieWrite[] {
  const maxAge = Math.floor((Date.parse(session.expiresAt) - now.getTime()) / 1000);
  if (maxAge <= 0) return clearedSessionCookies();
  const checkAt = Math.floor(nextCheckAt(session, now) / 1000);
  return [
    { name: SESSION_COOKIE, value: token, options: { ...cookieAttributes, maxAge } },
    {
      name: SESSION_CHECK_COOKIE,
      value: String(checkAt),
      options: { ...cookieAttributes, maxAge },
    },
    {
      name: SIGNED_IN_COOKIE,
      value: '1',
      options: { ...cookieAttributes, httpOnly: false, maxAge },
    },
  ];
}

/** All three removed: sign-out, or a session the API no longer accepts. */
export function clearedSessionCookies(): CookieWrite[] {
  return [
    ...[SESSION_COOKIE, SESSION_CHECK_COOKIE].map((name) => ({
      name,
      value: '',
      options: { ...cookieAttributes, maxAge: 0 },
    })),
    {
      name: SIGNED_IN_COOKIE,
      value: '',
      options: { ...cookieAttributes, httpOnly: false, maxAge: 0 },
    },
  ];
}

/** Try again this much later when the API could not say (down, slow, or an unexpected answer). */
export const CHECK_RETRY_SECONDS = 60;

/** Only the check cookie, moved `CHECK_RETRY_SECONDS` ahead; the session cookie stays as it is. */
export function checkLaterCookie(now: Date): CookieWrite {
  return {
    name: SESSION_CHECK_COOKIE,
    value: String(Math.floor(now.getTime() / 1000) + CHECK_RETRY_SECONDS),
    options: { ...cookieAttributes, maxAge: CHECK_RETRY_SECONDS },
  };
}

/**
 * The API extends a session once less than half of its idle window is left (ADR 0012), so the
 * expiry first moves half-way between now and `expiresAt` when `expiresAt` was just set: at
 * login, or right after an extension. Asking earlier only costs a call that changes nothing,
 * and the next check is then half-way again, so it converges in a few calls. A session already
 * capped at its absolute limit never moves again: the next check would be after it ends.
 */
export function nextCheckAt(session: ReportedExpiry, now: Date): number {
  const expiresAt = Date.parse(session.expiresAt);
  const limit = session.absoluteExpiresAt == null ? null : Date.parse(session.absoluteExpiresAt);
  if (limit !== null && expiresAt >= limit) return expiresAt;
  return now.getTime() + (expiresAt - now.getTime()) / 2;
}

/**
 * Whether a `document.cookie` string says this browser is signed in: `true` for `signed-in=1`,
 * otherwise `false`. A hint for the header only.
 */
export function signedInFromCookieHeader(header: string): boolean {
  return header.split(';').some((part) => part.trim() === `${SIGNED_IN_COOKIE}=1`);
}
