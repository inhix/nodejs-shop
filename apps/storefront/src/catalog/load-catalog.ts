import 'server-only';
import {
  categoryDetailSchema,
  categorySchema,
  slugSchema,
  storeProductFacetsSchema,
  storeProductListSchema,
} from '@shop/contracts';
import type {
  Category,
  CategoryDetail,
  Locale,
  StoreProductFacets,
  StoreProductList,
} from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import type { Loaded } from '@shop/next-session/api-result';
import { cache } from 'react';

import { getApiClient } from '../api-client';
import { getKeptApiClient } from '../kept-api-client';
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

/**
 * The current address of a category that is not in the list: another than `slug` when it has moved
 * (#626), `null` when there is none or nobody can say. Asked as the visitor, like the list.
 */
export async function currentCategorySlug(slug: string, locale: Locale): Promise<string | null> {
  if (!slugSchema.safeParse(slug).success) return null;
  const client = await getApiClient();
  const loaded = await load(categorySchema, () =>
    client.GET('/store/categories/{slug}', { params: { path: { slug }, query: { locale } } }),
  );
  return loaded.ok ? loaded.data.slug : null;
}

/**
 * A category's text and search fields (#630), kept for five minutes like the list. Only for a
 * category that is in the list: any address may be typed, and each answer takes up space. `null`
 * without an answer: the page is whole without them.
 */
export const getCategoryDetail = cache(
  async (slug: string, locale: Locale): Promise<CategoryDetail | null> => {
    const loaded = await load(categoryDetailSchema, () =>
      getKeptApiClient().GET('/store/categories/{slug}', {
        params: { path: { slug }, query: { locale } },
      }),
    );
    return loaded.ok ? loaded.data : null;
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
