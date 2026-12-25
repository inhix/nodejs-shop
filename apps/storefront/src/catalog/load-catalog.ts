import 'server-only';
import { storeProductFacetsSchema, storeProductListSchema } from '@shop/contracts';
import type { Category, Locale, StoreProductFacets, StoreProductList } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import type { Loaded } from '@shop/next-session/api-result';
import { cache } from 'react';

import { getApiClient } from '../api-client';
import { getPublicCategories, loadCategories } from '../seo/public-catalog';
import type { StoreFacetsQuery, StoreProductsQuery } from './catalog-params';

/**
 * The category list the storefront keeps for five minutes (`getKeptApiClient`): it is the same for
 * everyone, and its prices make it the API's most expensive answer while customers browse (#553).
 * A category that is not in it may be new, so the API is asked before the page answers 404.
 * Memoized for the request being rendered (React `cache`): the category layout, the page and its
 * metadata all read it, so they must pass the same arguments.
 */
export const getCategories = cache(
  async (locale: Locale, categorySlug?: string): Promise<Loaded<Category[]>> => {
    const kept = await getPublicCategories(locale);
    if (!kept.ok || categorySlug === undefined) return kept;
    if (kept.data.some((category) => category.slug === categorySlug)) return kept;
    // As the visitor, so that made-up addresses count towards their own limit.
    return loadCategories(await getApiClient(), locale);
  },
);

export async function getProducts(query: StoreProductsQuery): Promise<Loaded<StoreProductList>> {
  const client = await getApiClient();
  return load(storeProductListSchema, () => client.GET('/store/products', { params: { query } }));
}

/** The filters' counts (ADR 0033): asked once per page view, not for "Показати ще". */
export async function getFacets(query: StoreFacetsQuery): Promise<Loaded<StoreProductFacets>> {
  const client = await getApiClient();
  return load(storeProductFacetsSchema, () => client.GET('/store/facets', { params: { query } }));
}
