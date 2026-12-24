import 'server-only';
import { adminDiscountCodeSchema } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { cache } from 'react';

import { getApiClient } from '../api-client';

/** Asked once per request: the page and its title both need it. */
export const loadDiscount = cache(async (id: string) => {
  const client = await getApiClient();
  return load(adminDiscountCodeSchema, () =>
    client.GET('/admin/discount-codes/{id}', { params: { path: { id } } }),
  );
});
