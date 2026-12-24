import 'server-only';
import { adminUserSchema } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { cache } from 'react';

import { getApiClient } from '../api-client';

/** Asked once per request: the page and its title both need it. */
export const loadUser = cache(async (id: string) => {
  const client = await getApiClient();
  return load(adminUserSchema, () => client.GET('/admin/users/{id}', { params: { path: { id } } }));
});
