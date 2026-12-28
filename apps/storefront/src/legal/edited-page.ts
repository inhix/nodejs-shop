import 'server-only';
import { storeTextPageSchema, TEXT_PAGES } from '@shop/contracts';
import type { Locale, StoreTextPage, TextPage } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import type { Loaded } from '@shop/next-session/api-result';
import { cache } from 'react';

import { getEditedHome } from '../home/home-text';
import { getKeptApiClient } from '../kept-api-client';

/**
 * A page of the footer as an administrator saved it (#734); `page: null` while its start text
 * counts. An error is not the same: an older offer than the one in force must not be shown for it.
 */
export const getEditedPage = cache(
  (page: TextPage, locale: Locale): Promise<Loaded<StoreTextPage>> =>
    load(storeTextPageSchema, () =>
      getKeptApiClient().GET('/store/pages/{page}', {
        params: { path: { page }, query: { locale } },
      }),
    ),
);

/** The languages of the edited pages, by address: search engines get no page twice in Ukrainian. */
export async function editedPageLanguages(): Promise<ReadonlyMap<string, readonly Locale[]>> {
  const [home, ...pages] = await Promise.all([
    getEditedHome('uk').then((home) => ['/', home?.languages] as const),
    ...TEXT_PAGES.map(async (page) => {
      const loaded = await getEditedPage(page, 'uk');
      return [`/${page}`, loaded.ok ? loaded.data.page?.languages : undefined] as const;
    }),
  ]);
  return new Map(
    [home, ...pages].flatMap(([path, languages]) =>
      languages === undefined ? [] : [[path, languages] as const],
    ),
  );
}
