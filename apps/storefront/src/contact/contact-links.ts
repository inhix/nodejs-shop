import 'server-only';
import { storeContactLinksSchema } from '@shop/contracts';
import type { StoreContactLinks } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { cache } from 'react';

import { getPublicApiClient } from '../public-api-client';

export type ContactLink = StoreContactLinks['links'][number];

/**
 * The shop's social media and messengers, as an administrator set them (#685). Through the cached
 * public client, as the footer is on the pages Next.js keeps too. None when the API cannot say:
 * the rest of the page does not depend on them.
 */
export const getContactLinks = cache(async (): Promise<readonly ContactLink[]> => {
  const loaded = await load(storeContactLinksSchema, () =>
    getPublicApiClient().GET('/store/contact-links'),
  );
  return loaded.ok ? loaded.data.links : [];
});
