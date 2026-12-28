import 'server-only';
import type { Locale } from '@shop/contracts';
import { getTranslations } from 'next-intl/server';
import { PHASE_PRODUCTION_BUILD } from 'next/constants';
import { connection } from 'next/server';

import { getConfig } from '../config';

/**
 * The shop's own name and description (#666) are settings read when it runs. The build has none, so
 * a page finished during the build would keep the neutral name for good. Waiting for a request there
 * leaves the page to be made when somebody visits it. The root layout asks for the name, so this
 * covers every page. Only during the build: at run time it would also end the product page's cache.
 */
async function settings() {
  if (process.env.NEXT_PHASE === PHASE_PRODUCTION_BUILD) await connection();
  return getConfig();
}

/** The shop's name in the page's language: its own, or the neutral one. */
export async function shopName(locale: Locale): Promise<string> {
  const { SHOP_NAME_UK, SHOP_NAME_EN, SHOP_NAME_RU } = await settings();
  const own = { uk: SHOP_NAME_UK, en: SHOP_NAME_EN, ru: SHOP_NAME_RU }[locale] ?? SHOP_NAME_UK;
  return own ?? (await getTranslations({ locale, namespace: 'Shop' }))('name');
}

/** What search engines show under the home page. */
export async function shopDescription(locale: Locale): Promise<string> {
  const { SHOP_DESCRIPTION_UK, SHOP_DESCRIPTION_EN, SHOP_DESCRIPTION_RU } = await settings();
  const own = { uk: SHOP_DESCRIPTION_UK, en: SHOP_DESCRIPTION_EN, ru: SHOP_DESCRIPTION_RU }[locale];
  return own ?? (await getTranslations({ locale, namespace: 'Home' }))('description');
}
