import 'server-only';
import { createHash, timingSafeEqual } from 'node:crypto';

import { shopRefreshRequestSchema } from '@shop/contracts';
import { revalidateTag } from 'next/cache';

import { countCatalogChange } from './catalog-changes';
import { getConfig } from './config';
import { CATALOG_TAG, productTag } from './public-api-client';

/**
 * Forgets what staff have just changed, so the next visitor sees it (#643). The worker calls this
 * after a product or category was saved; a missed call only means the usual five minutes.
 *
 * `expire: 0`: the next visitor waits for the new page instead of getting the old one once more.
 */
export async function refreshShop(request: Request): Promise<Response> {
  const secret = getConfig().STOREFRONT_REFRESH_SECRET;
  // Not set up: as if the address did not exist.
  if (secret === undefined) return new Response(null, { status: 404 });
  if (!isBearer(request.headers.get('authorization'), secret)) {
    return new Response(null, { status: 401 });
  }
  const body = shopRefreshRequestSchema.safeParse(await request.json().catch(() => undefined));
  if (!body.success) return new Response(null, { status: 400 });

  // Lists and menus are kept by address, not by product: all of them are asked for again.
  countCatalogChange();
  const tags = 'everything' in body.data ? [CATALOG_TAG] : body.data.products.map(productTag);
  for (const tag of tags) revalidateTag(tag, { expire: 0 });
  return new Response(null, { status: 204 });
}

/** In constant time; hashed first, as `timingSafeEqual` needs equal lengths. */
function isBearer(header: string | null, secret: string): boolean {
  const hash = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(hash(header ?? ''), hash(`Bearer ${secret}`));
}
