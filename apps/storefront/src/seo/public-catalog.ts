import 'server-only';
import {
  storeCategoryListSchema,
  storePopularFabricsSchema,
  storeProductListSchema,
} from '@shop/contracts';
import type { Locale, ProductSummary, StoreCategory, StoreProductList } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import type { Loaded } from '@shop/next-session/api-result';
import { cache } from 'react';

import { getPublicApiClient } from '../public-api-client';

/**
 * The categories through the cached public client (#338): for pages shared by every visitor
 * (the home page, product pages), which must not read the visitor's session.
 */
export const getPublicCategories = cache(
  async (locale: Locale): Promise<Loaded<StoreCategory[]>> => {
    const loaded = await load(storeCategoryListSchema, () =>
      getPublicApiClient().GET('/store/categories', { params: { query: { locale } } }),
    );
    return loaded.ok ? { ok: true, data: loaded.data.items } : loaded;
  },
);

/** The newest products for the home page's "Новинки" (#338, decision 1). */
export async function getNewestProducts(
  locale: Locale,
  limit: number,
): Promise<Loaded<StoreProductList>> {
  return load(storeProductListSchema, () =>
    getPublicApiClient().GET('/store/products', {
      params: { query: { locale, sort: 'newest', limit } },
    }),
  );
}

/** The home page's "Популярні тканини" (#408), most bought first; empty until enough is sold. */
export async function getPopularFabrics(locale: Locale): Promise<ProductSummary[]> {
  const loaded = await load(storePopularFabricsSchema, () =>
    getPublicApiClient().GET('/store/popular-fabrics', { params: { query: { locale } } }),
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
