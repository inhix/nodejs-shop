import { storeCategoryListSchema, storeProductListSchema } from '@shop/contracts';
import type { ProductSummary, StoreCategory } from '@shop/contracts';
import type { ApiError } from '@shop/next-session/api-error';
import { load } from '@shop/next-session/api-result';
import type { MetadataRoute } from 'next';

import { getConfig } from '../config';
import { getKeptApiClient } from '../kept-api-client';
import { shownLanguages } from '../languages/shown-languages';
import { editedPageLanguages } from '../legal/edited-page';
import { sitemapEntries } from '../seo/sitemap-entries';

// Built on request from the API's kept answers: the build has no API (#338, decision 6).
export const dynamic = 'force-dynamic';

/** The API's largest page of products. */
const PAGE_SIZE = 100;

/**
 * `/sitemap.xml` (#338): empty while the shop is not indexable (`robots.txt` disallows all).
 * When part of the list cannot be loaded, the rest is still served (#432, Q13): leaving a page
 * out for a while does not remove it from a search engine. When no product loads at all the
 * request fails, so crawlers keep the sitemap they have and come back.
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const { STOREFRONT_URL, STOREFRONT_INDEXABLE } = getConfig();
  if (!STOREFRONT_INDEXABLE) return [];
  const [categories, products, languages, pages] = await Promise.all([
    loadCategories(),
    loadProducts(),
    shownLanguages(),
    editedPageLanguages(),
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

async function loadProducts(): Promise<ProductSummary[]> {
  const products: ProductSummary[] = [];
  let cursor: string | undefined;
  do {
    const query = { locale: 'uk' as const, limit: PAGE_SIZE, cursor };
    const page = await load(storeProductListSchema, () =>
      getKeptApiClient().GET('/store/products', { params: { query } }),
    );
    if (!page.ok) {
      if (cursor === undefined) throw new Error(`No sitemap: ${reason(page.error)}`);
      logGap(`the products after the first ${String(products.length)}`, page.error);
      break;
    }
    products.push(...page.data.items);
    cursor = page.data.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return products;
}

function reason({ status, code }: ApiError): string {
  return `the API answered ${String(status)} ${code}`;
}

function logGap(missing: string, error: ApiError): void {
  console.error(`sitemap.xml is without ${missing}: ${reason(error)}`);
}
