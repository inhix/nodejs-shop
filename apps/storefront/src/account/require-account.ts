import 'server-only';
import { userSchema } from '@shop/contracts';
import type { Locale, User } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import type { Loaded } from '@shop/next-session/api-result';

import { getApiClient } from '../api-client';
import { redirect } from '../i18n/navigation';

/**
 * The signed-in customer for an account page (#336). A guest, or a session the API no longer
 * accepts, goes to sign in and comes back to `back`. Other failures are the page's to show.
 */
export async function requireAccount(locale: Locale, back: string): Promise<Loaded<User>> {
  const client = await getApiClient();
  const me = await load(userSchema, () => client.GET('/me'));
  if (!me.ok && me.error.status === 401) {
    redirect({ href: { pathname: '/login', query: { next: back } }, locale });
  }
  return me;
}
