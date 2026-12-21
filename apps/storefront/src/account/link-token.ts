/**
 * The token in an emailed link's fragment (`/verify-email#token=…`, `/reset-password#token=…`):
 * the API puts it after `#` so it never reaches a server log (ADR 0023), which means only the
 * browser can read it (#316, decision 2). Kept free of `@shop/contracts` so Zod stays out of
 * the browser bundle; the server action checks the token with the contract.
 */

/** The token's length range the API accepts (`verifyEmailRequestSchema`, reset confirm). */
const MIN_LENGTH = 16;
const MAX_LENGTH = 128;

/** The `token` value of a `#token=…` fragment, or `null` when there is none that could be one. */
export function tokenFromHash(hash: string): string | null {
  const token = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash).get('token');
  if (token === null) return null;
  const trimmed = token.trim();
  return trimmed.length >= MIN_LENGTH && trimmed.length <= MAX_LENGTH ? trimmed : null;
}

/**
 * Reads the token from the address and removes the fragment at once, so it is not left in the
 * address bar, the history, or a screenshot. Browser only.
 */
export function takeTokenFromLocation(): string | null {
  const token = tokenFromHash(window.location.hash);
  if (window.location.hash !== '') {
    const { pathname, search } = window.location;
    window.history.replaceState(window.history.state, '', `${pathname}${search}`);
  }
  return token;
}
