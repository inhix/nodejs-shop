import type { ApiError } from '@shop/next-session/api-error';
import { UNAVAILABLE_CODE } from '@shop/next-session/api-error';
import { safeNextPath } from '@shop/next-session/next-path';

/** `?next=` never sends staff back to the form they just completed. */
const FORM_PAGES: ReadonlySet<string> = new Set([
  '/login',
  '/no-access',
  '/second-factor',
  '/second-factor/set-up',
]);

/** Where to go after signing in: `?next=` when it is a path on this site, else `null`. */
export function staffNextPath(value: unknown): string | null {
  return safeNextPath(value, { formPages: FORM_PAGES });
}

/** The page asking for the second factor's code, keeping where to go afterwards. */
export function secondFactorPath(next: string | null, { recovery = false } = {}): string {
  const query = new URLSearchParams();
  if (next !== null) query.set('next', next);
  if (recovery) query.set('recovery', '1');
  return query.size === 0 ? '/second-factor' : `/second-factor?${query.toString()}`;
}

/** The page where staff without a second factor set theirs up, keeping where to go afterwards. */
export function secondFactorSetUpPath(next: string | null): string {
  const page = '/second-factor/set-up';
  return next === null ? page : `${page}?${new URLSearchParams({ next }).toString()}`;
}

/** The keys under `Login.formErrors` in the messages. */
export type SignInFormError = 'invalidCredentials' | 'rateLimited' | 'unavailable' | 'generic';

/** The keys under `Login.fieldErrors` in the messages. */
export type SignInFieldError = 'emailInvalid' | 'passwordMissing' | 'passwordInvalid';

/**
 * What the sign-in form shows after a failed attempt: message keys, translated by the form.
 * `email` refills the form when it was sent without JavaScript; the password is never sent back.
 */
export interface SignInState {
  /** A new value per attempt, so the form can tell two results apart. 0 before the first. */
  readonly at: number;
  readonly formError?: SignInFormError;
  /** With `rateLimited`: whole minutes to wait, from the API's `Retry-After`. */
  readonly retryAfterMinutes?: number;
  readonly fieldErrors?: Partial<Record<'email' | 'password', SignInFieldError>>;
  readonly email?: string;
}

/**
 * The input the contract (`loginRequestSchema`) or the API refused, by field: the form has two,
 * and only their presence and the email's shape are checked at login. Anything else is
 * `generic`: the form has no other field to point at.
 */
export function invalidSignIn(
  errors: readonly { path: string; code: string }[],
  email: string,
): SignInState {
  const fieldErrors: Partial<Record<'email' | 'password', SignInFieldError>> = {};
  for (const { path, code } of errors) {
    if (path === 'email') fieldErrors.email = 'emailInvalid';
    else if (path === 'password') {
      fieldErrors.password = code === 'too_small' ? 'passwordMissing' : 'passwordInvalid';
    }
  }
  const at = Date.now();
  return Object.keys(fieldErrors).length === 0
    ? { at, formError: 'generic', email }
    : { at, fieldErrors, email };
}

/** Why the API refused a login (or could not be asked), as the form shows it. */
export function refusedSignIn(
  error: ApiError,
  email: string,
  retryAfterMinutes: number,
): SignInState {
  const at = Date.now();
  if (error.fieldErrors !== undefined && error.fieldErrors.length > 0) {
    return invalidSignIn(error.fieldErrors, email);
  }
  if (error.code === 'invalid_credentials') return { at, formError: 'invalidCredentials', email };
  if (error.code === 'rate_limited') {
    return { at, formError: 'rateLimited', retryAfterMinutes, email };
  }
  if (error.code === UNAVAILABLE_CODE || error.code === 'database_busy') {
    return { at, formError: 'unavailable', email };
  }
  return { at, formError: 'generic', email };
}
