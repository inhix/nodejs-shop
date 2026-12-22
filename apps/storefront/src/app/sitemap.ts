import { storeCategoryListSchema, storeProductListSchema } from '@shop/contracts';
import type { ProductSummary } from '@shop/contracts';
import type { MetadataRoute } from 'next';

import { getConfig } from '../config';
import { getPublicApiClient } from '../public-api-client';
import { sitemapEntries } from '../seo/sitemap-entries';

// Built on request from the API's cached answers: the build has no API (#338, decision 6).
export const dynamic = 'force-dynamic';

/** The API's largest page of products. */
const PAGE_SIZE = 100;

/** `/sitemap.xml` (#338): empty while the shop is not indexable (`robots.txt` disallows all). */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const { STOREFRONT_URL, STOREFRONT_INDEXABLE } = getConfig();
  if (!STOREFRONT_INDEXABLE) return [];
  const client = getPublicApiClient();
  const categories = storeCategoryListSchema.parse(
    (await client.GET('/store/categories', { params: { query: { locale: 'uk' } } })).data,
  ).items;
  const products: ProductSummary[] = [];
  let cursor: string | undefined;
  do {
    const page = storeProductListSchema.parse(
      (
        await client.GET('/store/products', {
          params: {
            query: { locale: 'uk', limit: PAGE_SIZE, ...(cursor === undefined ? {} : { cursor }) },
          },
        })
      ).data,
    );
    products.push(...page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return sitemapEntries(STOREFRONT_URL, categories, products);
}
