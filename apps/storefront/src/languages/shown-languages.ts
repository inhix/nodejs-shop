import 'server-only';
import { SHOP_LOCALES, storeLanguagesSchema } from '@shop/contracts';
import type { ShopLocale as Locale } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { cache } from 'react';

import { getPublicApiClient } from '../public-api-client';

/**
 * The languages an administrator left on (#729), Ukrainian first: for the language links and the
 * addresses search engines get. All of them when the API cannot say.
 */
export const shownLanguages = cache(async (): Promise<readonly Locale[]> => {
  const loaded = await load(storeLanguagesSchema, () =>
    getPublicApiClient().GET('/store/languages'),
  );
  return loaded.ok ? loaded.data.languages : SHOP_LOCALES;
});
