import 'server-only';
import type { ApiClient } from '@shop/api-client';
import {
  storeCategoryListSchema,
  storePopularFabricsSchema,
  storeProductListSchema,
  storeSalesSchema,
} from '@shop/contracts';
import type { Locale, ProductSummary, StoreCategory, StoreProductList } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import type { Loaded } from '@shop/next-session/api-result';
import { cache } from 'react';

import { getKeptApiClient } from '../kept-api-client';
import { getPublicApiClient } from '../public-api-client';

export async function loadCategories(
  client: ApiClient,
  locale: Locale,
): Promise<Loaded<StoreCategory[]>> {
  const loaded = await load(storeCategoryListSchema, () =>
    client.GET('/store/categories', { params: { query: { locale } } }),
  );
  return loaded.ok ? { ok: true, data: loaded.data.items } : loaded;
}

/**
 * The categories for what renders per request without reading the visitor's session (#338): the
 * home page, the header's menu and, through `getCategories`, the catalog pages.
 */
export const getPublicCategories = cache((locale: Locale) =>
  loadCategories(getKeptApiClient(), locale),
);

/** The categories for a page Next.js keeps: the product page's breadcrumbs. */
export const getCachedPageCategories = cache((locale: Locale) =>
  loadCategories(getPublicApiClient(), locale),
);

/**
 * Whether anything is on sale today, for the header's link (#752). Through the cached public
 * client: the header is on pages that Next.js keeps. No link when nobody can say.
 */
export const hasSales = cache(async (): Promise<boolean> => {
  const loaded = await load(storeSalesSchema, () => getPublicApiClient().GET('/store/sales'));
  return loaded.ok && loaded.data.active;
});

/** The newest products for the home page's "Новинки" (#338, decision 1). */
export async function getNewestProducts(
  locale: Locale,
  limit: number,
): Promise<Loaded<StoreProductList>> {
  return load(storeProductListSchema, () =>
    getKeptApiClient().GET('/store/products', {
      params: { query: { locale, sort: 'newest', limit } },
    }),
  );
}

/** The home page's "Популярні тканини" (#408), most bought first; empty until enough is sold. */
export async function getPopularFabrics(locale: Locale): Promise<ProductSummary[]> {
  const loaded = await load(storePopularFabricsSchema, () =>
    getKeptApiClient().GET('/store/popular-fabrics', { params: { query: { locale } } }),
  );
  // Without them the page shows newer products instead.
  return loaded.ok ? loaded.data.items : [];
}

/**
 * Other products of a category for a product page's "Схожі тканини" (#383): the newest few,
 * without the product itself. Through the cached public client, as the page is shared.
 */
export async function getSimilarProducts(
  locale: Locale,
  category: string,
  excludeId: string,
  limit: number,
): Promise<ProductSummary[]> {
  const loaded = await load(storeProductListSchema, () =>
    getPublicApiClient().GET('/store/products', {
      params: { query: { locale, category, sort: 'newest', limit: limit + 1 } },
    }),
  );
  // A page without them is still a whole page: the section is left out.
  return loaded.ok ? loaded.data.items.filter((item) => item.id !== excludeId).slice(0, limit) : [];
}
