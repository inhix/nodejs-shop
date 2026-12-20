import 'server-only';
import { storeCategoryListSchema, storeProductListSchema } from '@shop/contracts';
import type { Category, Locale, StoreProductList } from '@shop/contracts';
import { cache } from 'react';

import { getApiClient } from '../api-client';
import { load } from '../api-error/api-result';
import type { Loaded } from '../api-error/api-result';
import type { StoreProductsQuery } from './catalog-params';

/**
 * The category list. Memoized for the request being rendered (React `cache`, not a data
 * cache): the category layout, the page and its metadata all read it.
 */
export const getCategories = cache(async (locale: Locale): Promise<Loaded<Category[]>> => {
  const client = await getApiClient();
  const loaded = await load(storeCategoryListSchema, () =>
    client.GET('/store/categories', { params: { query: { locale } } }),
  );
  return loaded.ok ? { ok: true, data: loaded.data.items } : loaded;
});

export async function getProducts(query: StoreProductsQuery): Promise<Loaded<StoreProductList>> {
  const client = await getApiClient();
  return load(storeProductListSchema, () => client.GET('/store/products', { params: { query } }));
}
