import { storeCategoryListSchema, storeProductAddressesSchema } from '@shop/contracts';
import type { StoreCategory, StoreProductAddresses } from '@shop/contracts';
import type { ApiError } from '@shop/next-session/api-error';
import { load } from '@shop/next-session/api-result';
import type { MetadataRoute } from 'next';

import { getConfig } from '../config';
import { getKeptApiClient } from '../kept-api-client';
import { shownLanguages } from '../languages/shown-languages';
import { pageLanguages } from '../legal/edited-page';
import { sitemapEntries } from '../seo/sitemap-entries';

// Built on request from the API's kept answers: the build has no API (#338, decision 6).
export const dynamic = 'force-dynamic';

/**
 * `/sitemap.xml` (#338): empty while the shop is not indexable (`robots.txt` disallows all).
 * When the categories cannot be loaded, the rest is still served (#432, Q13): leaving a page
 * out for a while does not remove it from a search engine. When the products cannot, the
 * request fails, so crawlers keep the sitemap they have and come back.
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const { STOREFRONT_URL, STOREFRONT_INDEXABLE } = getConfig();
  if (!STOREFRONT_INDEXABLE) return [];
  const [categories, products, languages, pages] = await Promise.all([
    loadCategories(),
    loadProducts(),
    shownLanguages(),
    pageLanguages(),
  ]);
  return sitemapEntries(STOREFRONT_URL, categories, products, languages, pages);
}

async function loadCategories(): Promise<StoreCategory[]> {
  const loaded = await load(storeCategoryListSchema, () =>
    getKeptApiClient().GET('/store/categories', { params: { query: { locale: 'uk' } } }),
  );
  if (loaded.ok) return loaded.data.items;
  logGap('the categories', loaded.error);
  return [];
}

async function loadProducts(): Promise<StoreProductAddresses['items']> {
  const loaded = await load(storeProductAddressesSchema, () =>
    getKeptApiClient().GET('/store/product-addresses'),
  );
  if (!loaded.ok) throw new Error(`No sitemap: ${reason(loaded.error)}`);
  return loaded.data.items;
}

function reason({ status, code }: ApiError): string {
  return `the API answered ${String(status)} ${code}`;
}

function logGap(missing: string, error: ApiError): void {
  console.error(`sitemap.xml is without ${missing}: ${reason(error)}`);
}
