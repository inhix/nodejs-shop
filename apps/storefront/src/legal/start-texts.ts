import 'server-only';
import { LOCALES, TEXT_PAGES } from '@shop/contracts';
import type { Locale, PageContent, StartTexts } from '@shop/contracts';

import { analyticsOn } from '../analytics/umami';
import { startHomeText } from '../home/home-text';
import { startLegalText } from './load-legal';
import { forAnalytics, titleAndText } from './legal-text';
import type { LegalPage } from './legal-text';
import { settingsContacts } from './seller';

/**
 * What the shop shows until an administrator edits it (#734, ADR 0053), for the API at
 * `START_TEXTS_PATH`. Every word of it is on the shop's pages anyway, so it asks for no secret.
 */
export async function startTexts(): Promise<StartTexts> {
  const [uk, en, ru] = await Promise.all([
    startHomeText('uk'),
    startHomeText('en'),
    startHomeText('ru'),
  ]);
  const pages = await Promise.all(
    TEXT_PAGES.map(async (page) => [page, await contentOf(page)] as const),
  );
  const { sellerPhone = '', sellerEmail = '', sellerHours = '' } = settingsContacts();
  return {
    home: { texts: { uk, en, ru }, printing: true },
    pages: Object.fromEntries(pages) as StartTexts['pages'],
    contactDetails: { phone: sellerPhone, email: sellerEmail, hours: { uk: sellerHours } },
  };
}

async function contentOf(page: LegalPage): Promise<PageContent> {
  const texts = await Promise.all(
    LOCALES.map(async (locale: Locale) => {
      const source = await startLegalText(page, locale);
      return source === undefined
        ? []
        : [[locale, titleAndText(forAnalytics(source, analyticsOn()))] as const];
    }),
  );
  // Ukrainian is always there: the shop does not start without it.
  return { texts: Object.fromEntries(texts.flat()) as PageContent['texts'] };
}
