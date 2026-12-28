'use server';

import { currentUserSchema, loginRequestSchema, sessionSchema } from '@shop/contracts';
import { retryAfterMinutes, toApiError } from '@shop/next-session/api-error';
import { load } from '@shop/next-session/api-result';
import { clearSession, setSession } from '@shop/next-session/session';
import type { CookieWrite } from '@shop/next-session/session-cookie';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

import { getApiClient } from '../api-client';
import { languageCookie } from '../i18n/language-cookie';
import { staffLanguage } from '../i18n/languages';
import { clearedHadSessionCookie, hadSessionCookie } from './session-hint';
import {
  invalidSignIn,
  refusedSignIn,
  secondFactorPath,
  secondFactorSetUpPath,
  staffNextPath,
} from './sign-in-state';
import type { SignInState } from './sign-in-state';
import { isStaffRole } from './staff-check';

/**
 * Signs a staff member in, then goes to `next`. A customer's session is ended at once and never
 * kept: they land on the "no access" page. The role comes with the session the API just created
 * (`sessionSchema.user`); every page then asks `GET /me` again (`requireStaff`).
 */
export async function signIn(_previous: SignInState, form: FormData): Promise<SignInState> {
  const typed = form.get('email');
  const email = typeof typed === 'string' ? typed.slice(0, 254) : '';
  const body = loginRequestSchema.safeParse({ email: typed, password: form.get('password') });
  if (!body.success) {
    return invalidSignIn(
      body.error.issues.map((issue) => ({ path: issue.path.join('.'), code: issue.code })),
      email,
    );
  }
  const client = await getApiClient();
  const answer = await client
    .POST('/auth/login', { body: body.data })
    .catch((thrown: unknown) => toApiError(thrown));
  // No answer at all (network error, timeout).
  if (!('response' in answer)) return refusedSignIn(answer, email, 1);
  const { data, error, response } = answer;
  if (!response.ok) {
    return refusedSignIn(toApiError(error, response), email, retryAfterMinutes(response));
  }
  const session = sessionSchema.safeParse(data);
  if (!session.success) return { at: Date.now(), formError: 'generic', email };
  if (!isStaffRole(session.data.user.role)) {
    await endApiSession(session.data.token);
    await clearSession();
    redirect('/no-access');
  }
  await setSession(session.data);
  await write([hadSessionCookie(), languageCookie(staffLanguage(session.data.user.locale))]);
  const next = staffNextPath(form.get('next'));
  // Outside any try: Next.js carries the redirect as a thrown value.
  redirect(await pathAfterPassword(session.data.token, next));
}

/**
 * Ends the session: the API's, then the cookies, even when the API cannot be reached, so this
 * device is signed out either way.
 */
export async function signOut(): Promise<void> {
  await endApiSession();
  await clearSession();
  await write([clearedHadSessionCookie()]);
  redirect('/login');
}

/**
 * The code, or setting up the second factor, before `next`. Asked here only to keep `next`: without
 * an answer the staff page itself sends the person there (`requireStaff`), and the API refuses staff
 * calls until then.
 */
async function pathAfterPassword(sessionToken: string, next: string | null): Promise<string> {
  const client = await getApiClient({ sessionToken });
  const me = await load(currentUserSchema, () => client.GET('/me'));
  if (me.ok && me.data.secondFactor === 'required') return secondFactorPath(next);
  if (me.ok && me.data.secondFactor === 'setup_required') return secondFactorSetUpPath(next);
  return next ?? '/';
}

/** `POST /auth/logout`; a failure only leaves the session to end on its own. */
async function endApiSession(sessionToken?: string): Promise<void> {
  const client = await getApiClient(sessionToken === undefined ? {} : { sessionToken });
  try {
    await client.POST('/auth/logout');
  } catch {
    // Unreachable: the cookies are cleared anyway; the session ends at its idle limit.
  }
}

async function write(writes: readonly CookieWrite[]): Promise<void> {
  const jar = await cookies();
  for (const { name, value, options } of writes) jar.set(name, value, options);
}
