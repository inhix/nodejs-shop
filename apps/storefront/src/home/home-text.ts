import 'server-only';
import { storeHomePageSchema } from '@shop/contracts';
import type { HomeText, Locale } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { cache } from 'react';

import { MESSAGES } from '../i18n/messages';
import { getKeptApiClient } from '../kept-api-client';
import { shopDescription } from '../site/shop-name';

export interface HomePageTexts {
  readonly text: HomeText;
  /** Whether the part about printing is shown. */
  readonly printing: boolean;
  /** The language of `text`, where it is not the visitor's: Ukrainian, without a translation. */
  readonly language?: Locale;
  /** The languages it is written in; every one before it is edited. */
  readonly languages?: readonly Locale[];
}

/** The front page's texts before an administrator edits them (#734): the ones in `messages/`. */
export async function startHomeText(locale: Locale): Promise<HomeText> {
  const [{ Home: home }, description] = await Promise.all([
    MESSAGES[locale](),
    shopDescription(locale),
  ]);
  const { title, text, steps } = home.print;
  return {
    label: home.label,
    title: home.title,
    intro: home.intro,
    description,
    facts: home.heroFacts,
    print: { title, text, steps },
  };
}

/** The front page's texts as an administrator saved them; undefined before that, or without the API. */
export const getEditedHome = cache(async (locale: Locale) => {
  const loaded = await load(storeHomePageSchema, () =>
    getKeptApiClient().GET('/store/home-page', { params: { query: { locale } } }),
  );
  return loaded.ok ? (loaded.data.page ?? undefined) : undefined;
});

/** The front page's texts as they are now. While the API is down, better the first ones than no shop. */
export const homePage = cache(async (locale: Locale): Promise<HomePageTexts> => {
  const edited = await getEditedHome(locale);
  if (edited !== undefined) return edited;
  return { text: await startHomeText(locale), printing: true };
});
