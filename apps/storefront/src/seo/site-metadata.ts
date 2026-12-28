import 'server-only';
import { LOCALES } from '@shop/contracts';
import type { Locale } from '@shop/contracts';
import type { Metadata } from 'next';

import { getConfig } from '../config';
import { shownLanguages } from '../languages/shown-languages';
import { shopPictures } from '../shop-files/shop-files';
import { shopName } from '../site/shop-name';
import { pageAlternates } from './site-urls';

interface PublicPage {
  readonly indexable?: boolean;
  /** What a product or a category is translated into; every language for the shop's own pages. */
  readonly languages?: readonly Locale[];
}

/**
 * Metadata for a public page (#338): its canonical address and language alternates, from
 * `STOREFRONT_URL`. Only pages rendered per request or on demand call it: the build has no
 * configuration. `indexable: false` keeps the page out of search results while its links are
 * still followed (a filtered or searched catalog page, decision 4). So does a language that is not
 * among the page's `languages`: it would show search engines the Ukrainian text once more (#729).
 */
export async function publicPageMetadata(
  path: `/${string}`,
  locale: Locale,
  { indexable = true, languages = LOCALES }: PublicPage = {},
): Promise<Pick<Metadata, 'alternates' | 'robots'>> {
  const offered = (await shownLanguages()).filter((language) => languages.includes(language));
  return {
    alternates: pageAlternates(getConfig().STOREFRONT_URL, path, locale, offered),
    ...(indexable && languages.includes(locale) ? {} : { robots: { index: false, follow: true } }),
  };
}

/**
 * What a page shows when somebody shares its link (#666): its own photo, else the shop's picture.
 * Next.js adds the page's title and description. A page's `openGraph` replaces the layout's whole,
 * so a page with a photo calls this again.
 */
export async function sharedLink(
  locale: Locale,
  photo?: { url: string; alt: string },
): Promise<NonNullable<Metadata['openGraph']>> {
  const siteName = await shopName(locale);
  const { share } = shopPictures();
  const own = share && {
    url: `${getConfig().STOREFRONT_URL}${share.path}`,
    width: share.width,
    height: share.height,
    alt: siteName,
  };
  const image = photo ?? own;
  return { type: 'website', siteName, ...(image && { images: [image] }) };
}
