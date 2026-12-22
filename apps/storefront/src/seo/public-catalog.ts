import 'server-only';
import { storeCategoryListSchema, storeProductListSchema } from '@shop/contracts';
import type { Category, Locale, StoreProductList } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import type { Loaded } from '@shop/next-session/api-result';
import { cache } from 'react';

import { getPublicApiClient } from '../public-api-client';

/**
 * The categories through the cached public client (#338): for pages shared by every visitor
 * (the home page, product pages), which must not read the visitor's session.
 */
export const getPublicCategories = cache(async (locale: Locale): Promise<Loaded<Category[]>> => {
  const loaded = await load(storeCategoryListSchema, () =>
    getPublicApiClient().GET('/store/categories', { params: { query: { locale } } }),
  );
  return loaded.ok ? { ok: true, data: loaded.data.items } : loaded;
});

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
