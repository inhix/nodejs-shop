'use server';

import {
  CART_TOKEN_HEADER,
  cartSchema,
  localeSchema,
  loginRequestSchema,
  registerRequestSchema,
  sessionSchema,
} from '@shop/contracts';
import { cookies } from 'next/headers';
import type { z } from 'zod';

import { getApiClient } from '../api-client';
import type { ApiError } from '../api-error/api-error';
import { toApiError, UNKNOWN_ERROR_CODE } from '../api-error/api-error';
import { load } from '../api-error/api-result';
import { cartCookies, clearedCartCountCookie, clearedCartTokenCookie } from '../cart/cart-cookie';
import { getCartToken } from '../cart/cart-token';
import { redirect } from '../i18n/navigation';
import type { CookieWrite } from '../session/session-cookie';
import { clearSession, setSession } from '../session/session';
import { safeNextPath } from './next-path';

/**
 * What the sign-in and register forms show after a failed attempt (#314). Codes only; the page
 * translates them. `values` refills the form when it was sent without JavaScript; the password
 * is never sent back.
 */
export interface AuthFormState {
  /** A new value per attempt, so the form can tell two results apart. 0 before the first. */
  readonly at: number;
  /** About the whole form: `invalid_credentials`, `rate_limited`, `unavailable`, … */
  readonly formError?: string;
  /** With `rate_limited`: whole minutes to wait, from the API's `Retry-After`. */
  readonly retryAfterMinutes?: number;
  /** Field name → the API's or the contract's code, e.g. `email_taken`, `password_breached`. */
  readonly fieldErrors?: Readonly<Record<string, string>>;
  readonly values?: Readonly<Record<string, string>>;
}

/** The fields sent back to refill a form; never the password. */
const REFILLED = ['email', 'firstName', 'lastName'] as const;

interface ApiAnswer {
  data?: unknown;
  error?: unknown;
  response: Response;
}

/**
 * The page's language, sent by the form: Next.js does not let a server action read the route's
 * locale (`next/root-params`). Anything else counts as Ukrainian, the default.
 */
const formLocaleSchema = localeSchema.catch('uk');

function localeOf(form: FormData) {
  return formLocaleSchema.parse(form.get('locale'));
}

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
 * stays with the account. A guest token left by a failed merge stays, with its guest cart.
 */
export async function signOut(form: FormData): Promise<void> {
  const client = await getApiClient();
  try {
    await client.POST('/auth/logout');
  } catch {
    // Unreachable: the cookies below still sign this device out; the session ends on its own.
  }
  await clearSession();
  await write([clearedCartCountCookie()]);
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

async function send(call: () => Promise<ApiAnswer>): Promise<ApiAnswer | ApiError> {
  try {
    return await call();
  } catch (thrown) {
    return toApiError(thrown);
  }
}

function refused(
  error: ApiError,
  response: Response,
  values: Record<string, string>,
): AuthFormState {
  const at = Date.now();
  if (error.code === 'email_taken') return { at, fieldErrors: { email: 'email_taken' }, values };
  if (error.fieldErrors !== undefined && error.fieldErrors.length > 0) {
    return { at, fieldErrors: byField(error.fieldErrors), values };
  }
  if (error.code === 'rate_limited') {
    const seconds = Number(response.headers.get('retry-after'));
    const minutes = Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds / 60) : 1;
    return { at, formError: error.code, retryAfterMinutes: minutes, values };
  }
  return { at, formError: error.code, values };
}

/** The contract refused the input before any call: the same codes the API would answer. */
function invalid(error: z.ZodError, values: Record<string, string>): AuthFormState {
  return {
    at: Date.now(),
    fieldErrors: byField(
      error.issues.map((issue) => ({ path: issue.path.join('.'), code: issue.code })),
    ),
    values,
  };
}

/** The first code for each field. */
function byField(errors: readonly { path: string; code: string }[]): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const { path, code } of errors) fields[path] ??= code;
  return fields;
}

function refill(form: FormData): Record<string, string> {
  const values: Record<string, string> = {};
  for (const name of REFILLED) {
    const value = form.get(name);
    if (typeof value === 'string') values[name] = value.slice(0, 254);
  }
  return values;
}

async function write(writes: readonly CookieWrite[]): Promise<void> {
  const jar = await cookies();
  for (const { name, value, options } of writes) jar.set(name, value, options);
}
