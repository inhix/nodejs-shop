'use server';

import {
  passwordResetConfirmRequestSchema,
  passwordResetRequestSchema,
  verifyEmailRequestSchema,
} from '@shop/contracts';
import { toApiError } from '@shop/next-session/api-error';
import { clearSession } from '@shop/next-session/session';

import { getApiClient } from '../api-client';
import { clearedCartCountCookie } from '../cart/cart-cookie';
import { clearedOrdersCookie } from '../checkout/order-cookie';
import { redirect } from '../i18n/navigation';
import type { AuthFormState } from './form-actions';
import { invalid, localeOf, refill, refused, send, write } from './form-actions';

/** The reset link is unknown, used or expired: the API's code, also used when it is malformed. */
const INVALID_RESET_LINK = 'invalid_password_reset_token';

/**
 * Emails a reset link (#316). The API answers the same whether or not an account has the email,
 * so the page always says "if an account exists, a link is on its way".
 */
export async function requestPasswordReset(
  _previous: AuthFormState,
  form: FormData,
): Promise<AuthFormState> {
  const values = refill(form);
  const body = passwordResetRequestSchema.safeParse({ email: form.get('email') });
  if (!body.success) return invalid(body.error, values);
  const client = await getApiClient();
  const answer = await send(() => client.POST('/auth/password-reset/request', { body: body.data }));
  if (!('response' in answer)) return { at: Date.now(), formError: answer.code, values };
  if (!answer.response.ok) {
    return refused(toApiError(answer.error, answer.response), answer.response, values);
  }
  return { at: Date.now(), done: true, values };
}

/**
 * Sets the new password with the link's token (#316, decision 3). The API ends every session of
 * the user and signs no one in, so this browser's session cookies go too (and the cart count,
 * which belongs to the account); then to sign-in with a note.
 */
export async function confirmPasswordReset(
  _previous: AuthFormState,
  form: FormData,
): Promise<AuthFormState> {
  const body = passwordResetConfirmRequestSchema.safeParse({
    token: form.get('token'),
    newPassword: form.get('newPassword'),
  });
  if (!body.success) {
    // A malformed token is a broken link, not something to fix in the form.
    if (body.error.issues.some((issue) => issue.path[0] === 'token')) {
      return { at: Date.now(), formError: INVALID_RESET_LINK };
    }
    return invalid(body.error, {});
  }
  const client = await getApiClient();
  const answer = await send(() => client.POST('/auth/password-reset/confirm', { body: body.data }));
  if (!('response' in answer)) return { at: Date.now(), formError: answer.code };
  if (!answer.response.ok) {
    return refused(toApiError(answer.error, answer.response), answer.response, {});
  }
  await clearSession();
  // As at sign-out: guest orders this browser could open too (#613).
  await write([clearedCartCountCookie(), clearedOrdersCookie()]);
  return redirect({
    href: { pathname: '/login', query: { reset: '1' } },
    locale: localeOf(form),
  });
}

/** What the verification page shows. */
export type VerifyEmailResult =
  | { readonly result: 'verified' }
  | { readonly result: 'invalid' }
  /** No session, or an ended one: the link works only in its own account (#476 U1). */
  | { readonly result: 'signIn' }
  | { readonly result: 'otherAccount' }
  | { readonly result: 'error'; readonly code: string };

/**
 * Confirms the email with the link's token (#316, decision 1): called by the page once it has
 * read the token from the fragment. A malformed token counts as an invalid link.
 */
export async function verifyEmail(token: unknown): Promise<VerifyEmailResult> {
  const body = verifyEmailRequestSchema.safeParse({ token });
  if (!body.success) return { result: 'invalid' };
  const client = await getApiClient();
  const answer = await send(() => client.POST('/auth/verify-email', { body: body.data }));
  if (!('response' in answer)) return { result: 'error', code: answer.code };
  if (answer.response.ok) return { result: 'verified' };
  const error = toApiError(answer.error, answer.response);
  if (answer.response.status === 401) return { result: 'signIn' };
  if (error.code === 'verification_for_other_account') return { result: 'otherAccount' };
  if (error.code === 'invalid_verification_token') return { result: 'invalid' };
  return { result: 'error', code: error.code };
}

/**
 * Emails a new verification link to the signed-in customer (#316, decision 4). The API allows
 * one a minute and five a day; `email_already_verified` when there is nothing to confirm.
 */
export async function resendVerification(): Promise<AuthFormState> {
  const client = await getApiClient();
  const answer = await send(() => client.POST('/me/email-verification'));
  if (!('response' in answer)) return { at: Date.now(), formError: answer.code };
  if (!answer.response.ok) {
    return refused(toApiError(answer.error, answer.response), answer.response, {});
  }
  return { at: Date.now(), done: true };
}
