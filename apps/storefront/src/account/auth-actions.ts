'use server';

import {
  CART_TOKEN_HEADER,
  cartSchema,
  loginRequestSchema,
  registerRequestSchema,
  sessionSchema,
} from '@shop/contracts';
import type { ApiError } from '@shop/next-session/api-error';
import { toApiError, UNKNOWN_ERROR_CODE } from '@shop/next-session/api-error';
import { load } from '@shop/next-session/api-result';
import { clearSession, setSession } from '@shop/next-session/session';

import { getApiClient } from '../api-client';
import { cartCookies, clearedCartCountCookie, clearedCartTokenCookie } from '../cart/cart-cookie';
import { getCartToken } from '../cart/cart-token';
import { clearedOrdersCookie } from '../checkout/order-cookie';
import { redirect } from '../i18n/navigation';
import type { ApiAnswer, AuthFormState } from './form-actions';
import { invalid, localeOf, refill, refused, send, write } from './form-actions';
import { safeNextPath } from './next-path';

export type { AuthFormState } from './form-actions';

/** Signs in with email and password, merges the guest cart, then goes to `next` (decision 3). */
export async function signIn(_previous: AuthFormState, form: FormData): Promise<AuthFormState> {
  const values = refill(form);
  const body = loginRequestSchema.safeParse({
    email: form.get('email'),
    password: form.get('password'),
  });
  if (!body.success) return invalid(body.error, values);
  const client = await getApiClient();
  const answer = await send(() => client.POST('/auth/login', { body: body.data }));
  return finish(answer, form, values);
}

/** Creates a customer account in the page's language, signs in, merges the guest cart. */
export async function register(_previous: AuthFormState, form: FormData): Promise<AuthFormState> {
  const values = refill(form);
  const locale = localeOf(form);
  const body = registerRequestSchema.safeParse({
    email: form.get('email'),
    password: form.get('password'),
    firstName: form.get('firstName'),
    lastName: form.get('lastName'),
    locale,
  });
  if (!body.success) return invalid(body.error, values);
  const client = await getApiClient();
  const answer = await send(() => client.POST('/auth/register', { body: body.data }));
  return finish(answer, form, values);
}

/**
 * Ends the session (decision 5): the API's, then the cookies, even when the API cannot be
 * reached, so this device is signed out either way. The header's count goes too: the cart
 * stays with the account. So do the guest orders this browser could open (#593): their emails still
 * have the link. A guest token left by a failed merge stays, with its guest cart.
 */
export async function signOut(form: FormData): Promise<void> {
  const client = await getApiClient();
  try {
    await client.POST('/auth/logout');
  } catch {
    // Unreachable: the cookies below still sign this device out; the session ends on its own.
  }
  await clearSession();
  await write([clearedCartCountCookie(), clearedOrdersCookie()]);
  redirect({ href: '/', locale: localeOf(form) });
}

/** After login or register: keep the session, merge the cart, redirect; or say what failed. */
async function finish(
  answer: ApiAnswer | ApiError,
  form: FormData,
  values: Record<string, string>,
): Promise<AuthFormState> {
  if (!('response' in answer)) return { at: Date.now(), formError: answer.code, values };
  const { data, error, response } = answer;
  if (!response.ok) return refused(toApiError(error, response), response, values);
  const session = sessionSchema.safeParse(data);
  if (!session.success) return { at: Date.now(), formError: UNKNOWN_ERROR_CODE, values };
  await setSession(session.data);
  await takeOverCart(session.data.token);
  // Outside any try: Next.js carries the redirect as a thrown value.
  return redirect({
    href: safeNextPath(form.get('next')) ?? '/account',
    locale: localeOf(form),
  });
}

/**
 * The guest cart joins the customer's (decision 4): merged with the guest token, which is then
 * forgotten, as the API deleted that cart. Without a guest cart, the customer's own cart is read
 * for the header's count. Never blocks signing in: on failure the guest token stays, and the
 * next sign-in merges it (the API makes a repeat safe).
 */
async function takeOverCart(sessionToken: string): Promise<void> {
  const guest = await getCartToken();
  const client = await getApiClient({ sessionToken });
  const loaded =
    guest === undefined
      ? await load(cartSchema, () => client.GET('/store/cart'))
      : await load(cartSchema, () =>
          client.POST('/me/cart/merge', { params: { header: { [CART_TOKEN_HEADER]: guest } } }),
        );
  if (!loaded.ok) return;
  await write([
    ...(guest === undefined ? [] : [clearedCartTokenCookie()]),
    ...cartCookies(undefined, loaded.data),
  ]);
}
