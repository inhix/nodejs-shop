import 'server-only';
import { adminProductSchema } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { cache } from 'react';

import { getApiClient } from '../api-client';

/** Asked once per request: the page and its title both need it. */
export const loadProduct = cache(async (id: string) => {
  const client = await getApiClient();
  return load(adminProductSchema, () =>
    client.GET('/admin/products/{id}', { params: { path: { id } } }),
  );
});
