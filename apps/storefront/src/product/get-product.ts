import 'server-only';
import { productDetailSchema, slugSchema } from '@shop/contracts';
import type { Locale, ProductDetail } from '@shop/contracts';
import { toApiError } from '@shop/next-session/api-error';
import type { ApiError } from '@shop/next-session/api-error';
import { cache } from 'react';

import { getPublicApiClient } from '../public-api-client';

/** The API could not give a product page. Rendered by the `[locale]` error boundary. */
export class ProductLoadError extends Error {
  constructor(readonly apiError: ApiError) {
    super(`Product could not be loaded: ${String(apiError.status)} ${apiError.code}`);
    this.name = 'ProductLoadError';
  }
}

/**
 * A product page's data, or `null` when no product on sale has this slug. A slug the API would
 * refuse is `null` without a request, so made-up URLs do not spend the API's rate limit.
 * Wrapped in React's `cache`: `generateMetadata` and the page share one call per render.
 */
export const getProduct = cache(
  async (slug: string, locale: Locale): Promise<ProductDetail | null> => {
    if (!slugSchema.safeParse(slug).success) return null;
    const { data, error, response } = await getPublicApiClient().GET('/store/products/{slug}', {
      params: { path: { slug }, query: { locale } },
    });
    if (response.status === 404) return null;
    if (data === undefined) throw new ProductLoadError(toApiError(error, response));
    return productDetailSchema.parse(data);
  },
);
