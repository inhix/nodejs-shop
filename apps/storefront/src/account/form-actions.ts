import 'server-only';
import { shopLocaleSchema } from '@shop/contracts';
import type { ApiError } from '@shop/next-session/api-error';
import { retryAfterMinutes, toApiError } from '@shop/next-session/api-error';
import type { CookieWrite } from '@shop/next-session/session-cookie';
import { cookies } from 'next/headers';
import type { z } from 'zod';

/**
 * Shared by the account forms' server actions (#314, #316): a `'use server'` module may export
 * only actions, so their helpers live here.
 */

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
  /** With `rate_limited` and a wait over 90 minutes (a daily limit): whole hours instead. */
  readonly retryAfterHours?: number;
  /** Field name → the API's or the contract's code, e.g. `email_taken`, `password_breached`. */
  readonly fieldErrors?: Readonly<Record<string, string>>;
  readonly values?: Readonly<Record<string, string>>;
  /** The request went through and the form says so (a reset link or a verification email sent). */
  readonly done?: boolean;
}

/** Longer waits are shown in hours (#321). */
const LONG_WAIT_MINUTES = 90;

/** The fields sent back to refill a form; never the password. */
export const REFILLED = ['email', 'firstName', 'lastName'] as const;

/** The fields of "Особисті дані" (#400). */
export const PROFILE_FIELDS = ['lastName', 'firstName', 'paternalName', 'phone'] as const;

export type ProfileField = (typeof PROFILE_FIELDS)[number];

export interface ApiAnswer {
  data?: unknown;
  error?: unknown;
  response: Response;
}

/**
 * The page's language, sent by the form: Next.js does not let a server action read the route's
 * locale (`next/root-params`). Anything else counts as Ukrainian, the default.
 */
const formLocaleSchema = shopLocaleSchema.catch('uk');

export function localeOf(form: FormData) {
  return formLocaleSchema.parse(form.get('locale'));
}

export async function send(call: () => Promise<ApiAnswer>): Promise<ApiAnswer | ApiError> {
  try {
    return await call();
  } catch (thrown) {
    return toApiError(thrown);
  }
}

export function refused(
  error: ApiError,
  response: Response,
  values: Record<string, string>,
): AuthFormState {
  const at = Date.now();
  if (error.code === 'email_taken') return { at, fieldErrors: { email: 'email_taken' }, values };
  if (error.fieldErrors !== undefined && error.fieldErrors.length > 0) {
    return { at, fieldErrors: byField(error.fieldErrors), values };
  }
  return { at, formError: error.code, ...waitOf(error, response), values };
}

/** How long to wait after `rate_limited`; nothing for other errors. */
export function waitOf(
  error: ApiError,
  response: Response | undefined,
): Pick<AuthFormState, 'retryAfterMinutes' | 'retryAfterHours'> {
  if (error.code !== 'rate_limited' || response === undefined) return {};
  const minutes = retryAfterMinutes(response);
  // #321: "через 1433 хвилини" reads badly; past an hour and a half, say hours.
  return minutes > LONG_WAIT_MINUTES
    ? { retryAfterHours: Math.ceil(minutes / 60) }
    : { retryAfterMinutes: minutes };
}

/** The contract refused the input before any call: the same codes the API would answer. */
export function invalid(error: z.ZodError, values: Record<string, string>): AuthFormState {
  return {
    at: Date.now(),
    fieldErrors: byField(
      error.issues.map((issue) => ({ path: issue.path.join('.'), code: issue.code })),
    ),
    values,
  };
}

/** The first code for each field. */
export function byField(errors: readonly { path: string; code: string }[]): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const { path, code } of errors) fields[path] ??= code;
  return fields;
}

export function refill(
  form: FormData,
  fields: readonly string[] = REFILLED,
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const name of fields) {
    const value = form.get(name);
    if (typeof value === 'string') values[name] = value.slice(0, 254);
  }
  return values;
}

export async function write(writes: readonly CookieWrite[]): Promise<void> {
  const jar = await cookies();
  for (const { name, value, options } of writes) jar.set(name, value, options);
}
