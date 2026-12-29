import 'server-only';
import { storeTextPageSchema, TEXT_PAGES } from '@shop/contracts';
import type { Locale, StoreTextPage, TextPage } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import type { Loaded } from '@shop/next-session/api-result';
import { cache } from 'react';

import { getEditedHome } from '../home/home-text';
import { getKeptApiClient } from '../kept-api-client';
import { loadLegalText } from './load-legal';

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

/** The languages of the front page and the footer's pages, by address: search engines get no page twice in Ukrainian. */
export async function pageLanguages(): Promise<ReadonlyMap<string, readonly Locale[]>> {
  const [home, ...pages] = await Promise.all([
    getEditedHome('uk').then((home) => ['/', home?.languages] as const),
    ...TEXT_PAGES.map(async (page) => {
      const loaded = await getEditedPage(page, 'uk');
      if (!loaded.ok) return [`/${page}`, undefined] as const;
      const { languages } = loaded.data.page ?? (await loadLegalText(page, 'uk'));
      return [`/${page}`, languages] as const;
    }),
  ]);
  return new Map(
    [home, ...pages].flatMap(([path, languages]) =>
      languages === undefined ? [] : [[path, languages] as const],
    ),
  );
}
