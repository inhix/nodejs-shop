import 'server-only';
import type { Locale } from '@shop/contracts';
import type { Metadata } from 'next';

import { getConfig } from '../config';
import { pageAlternates } from './site-urls';

/**
 * Metadata for a public page (#338): its canonical address and language alternates, from
 * `STOREFRONT_URL`. Only pages rendered per request or on demand call it: the build has no
 * configuration. `indexable: false` keeps the page out of search results while its links are
 * still followed (a filtered or searched catalog page, decision 4).
 */
export function publicPageMetadata(
  path: `/${string}`,
  locale: Locale,
  { indexable = true }: { indexable?: boolean } = {},
): Pick<Metadata, 'alternates' | 'robots'> {
  return {
    alternates: pageAlternates(getConfig().STOREFRONT_URL, path, locale),
    ...(indexable ? {} : { robots: { index: false, follow: true } }),
  };
}
