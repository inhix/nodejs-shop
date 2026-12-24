import 'server-only';
import { adminCategoryListSchema } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { cache } from 'react';

import { getApiClient } from '../api-client';

/** Every category, asked for once per request: a page and its title both need them. */
export const loadCategories = cache(async () => {
  const client = await getApiClient();
  return load(adminCategoryListSchema, () => client.GET('/admin/categories'));
});
