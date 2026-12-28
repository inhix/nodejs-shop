import type { CookieWrite } from '@shop/next-session/session-cookie';

import type { StaffLanguage } from './languages';

/**
 * A copy of the account's language on this device, written on sign-in and on a change, so that no
 * page has to ask the API first and `/login` has it too (ADR 0054). It outlives the session.
 */
export const LANGUAGE_COOKIE = '__Host-language';

const YEAR = 365 * 24 * 60 * 60;

export function languageCookie(language: StaffLanguage): CookieWrite {
  return {
    name: LANGUAGE_COOKIE,
    value: language,
    options: { httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: YEAR },
  };
}
