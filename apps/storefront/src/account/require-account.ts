import 'server-only';
import { currentUserSchema } from '@shop/contracts';
import type { CurrentUser, ShopLocale as Locale } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import type { Loaded } from '@shop/next-session/api-result';

import { getApiClient } from '../api-client';
import { redirect } from '../i18n/navigation';

/**
 * The signed-in customer for an account page (#336). A guest, or a session the API no longer
 * accepts, goes to sign in and comes back to `back`. Other failures are the page's to show.
 */
export async function requireAccount(locale: Locale, back: string): Promise<Loaded<CurrentUser>> {
  const client = await getApiClient();
  const me = await load(currentUserSchema, () => client.GET('/me'));
  if (!me.ok && me.error.status === 401) {
    redirect({ href: { pathname: '/login', query: { next: back } }, locale });
  }
  return me;
}

/**
 * Whether staff still owe their code before changing the password or ending sessions (ADR 0037,
 * #593): the API refuses both until then.
 */
export function owesCode(me: Loaded<CurrentUser>): boolean {
  return me.ok && me.data.secondFactor === 'required';
}
