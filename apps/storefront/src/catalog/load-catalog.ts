import 'server-only';
import { storeCategoryListSchema, storeProductListSchema } from '@shop/contracts';
import type { Category, Locale, StoreProductList } from '@shop/contracts';
import { cache } from 'react';
import type { z } from 'zod';

import { getApiClient } from '../api-client';
import type { ApiError } from '../api-error/api-error';
import { toApiError, UNKNOWN_ERROR_CODE } from '../api-error/api-error';
import type { StoreProductsQuery } from './catalog-params';

export type Loaded<T> = { ok: true; data: T } | { ok: false; error: ApiError };

/**
 * Runs one API call. The answer is parsed with the contract's schema: another shape is an
 * error, never a guess. `getApiClient()` stays outside the `try`: it reads the request's
 * headers, and Next.js must see that, not have it caught.
 */
async function load<T>(
  schema: z.ZodType<T>,
  call: () => Promise<{ data?: unknown; error?: unknown; response: Response }>,
): Promise<Loaded<T>> {
  try {
    const { data, error, response } = await call();
    if (!response.ok) return { ok: false, error: toApiError(error, response) };
    const parsed = schema.safeParse(data);
    return parsed.success
      ? { ok: true, data: parsed.data }
      : { ok: false, error: { status: response.status, code: UNKNOWN_ERROR_CODE } };
  } catch (thrown) {
    return { ok: false, error: toApiError(thrown) };
  }
}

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
