import type { CookieWrite } from '@shop/next-session/session-cookie';

/**
 * Set on sign-in and cleared on sign-out, so that a request without a session cookie can tell
 * "the session ended" (a staff session's idle or absolute limit, ADR 0012, after which the
 * browser drops the session cookie) from "never signed in here". The login page then says the
 * session ended. Only `1`, no name or ID; tampering with it only changes that message.
 */
export const HAD_SESSION_COOKIE = '__Host-had-session';

/** Long enough to outlast a weekend; the message is only a courtesy after that. */
const HAD_SESSION_MAX_AGE = 30 * 24 * 60 * 60;

const attributes = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' } as const;

export function hadSessionCookie(): CookieWrite {
  return {
    name: HAD_SESSION_COOKIE,
    value: '1',
    options: { ...attributes, maxAge: HAD_SESSION_MAX_AGE },
  };
}

export function clearedHadSessionCookie(): CookieWrite {
  return { name: HAD_SESSION_COOKIE, value: '', options: { ...attributes, maxAge: 0 } };
}
