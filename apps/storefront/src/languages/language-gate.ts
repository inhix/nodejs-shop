import 'server-only';
import { createApiClient } from '@shop/api-client';
import { DEFAULT_LOCALE, SHOP_LOCALES, storeLanguagesSchema } from '@shop/contracts';
import type { ShopLocale as Locale } from '@shop/contracts';

import { catalogChanges } from '../catalog-changes';
import { getConfig } from '../config';
import { localeInPath } from '../i18n/site-locale';
import { PUBLIC_REVALIDATE_SECONDS } from '../public-api-client';

/** A page waits at most this long for the answer; after that its language counts as on. */
const TIMEOUT_MS = 2_000;
/** Without an answer the API is asked again after this long, not by every visitor. */
const RETRY_AFTER_MS = 10_000;

interface Known {
  readonly languages: readonly Locale[];
  readonly until: number;
  /** `catalogChanges()` when it was asked: an administrator may have changed it since. */
  readonly changes: number;
}

let known: Known | undefined;

/**
 * Where a page of a language that is turned off leads (#729): the same page in Ukrainian.
 * `undefined` for every other page. The answer is kept, as this runs before every page.
 */
export async function languageOffPath(pathname: string): Promise<string | undefined> {
  const locale = localeInPath(pathname);
  if (locale === DEFAULT_LOCALE || (await languagesNow()).includes(locale)) return undefined;
  // One slash at the start: a browser reads `//name` as another site's address.
  return pathname.replace(/^\/[^/]*\/*/, '/');
}

async function languagesNow(): Promise<readonly Locale[]> {
  const changes = catalogChanges();
  if (known?.changes === changes && Date.now() < known.until) return known.languages;
  const languages = await ask();
  known = {
    languages: languages ?? known?.languages ?? SHOP_LOCALES,
    until:
      Date.now() + (languages === undefined ? RETRY_AFTER_MS : PUBLIC_REVALIDATE_SECONDS * 1000),
    changes,
  };
  return known.languages;
}

/** One question in five minutes for all visitors, so it counts against this server (ADR 0008). */
async function ask(): Promise<readonly Locale[] | undefined> {
  try {
    const { data } = await createApiClient({ baseUrl: getConfig().API_URL }).GET(
      '/store/languages',
      { signal: AbortSignal.timeout(TIMEOUT_MS), cache: 'no-store' },
    );
    return storeLanguagesSchema.safeParse(data).data?.languages;
  } catch {
    return undefined;
  }
}
