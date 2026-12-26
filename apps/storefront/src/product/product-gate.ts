import 'server-only';
import { clientHeaders, createApiClient } from '@shop/api-client';
import { slugSchema } from '@shop/contracts';

import { getConfig } from '../config';

/** A page waits at most this long for the answer; after that it is rendered without one. */
const TIMEOUT_MS = 2_000;
/** More products than the shop will have soon; a slug is a few dozen bytes. */
const MAX_KNOWN = 20_000;

const PRODUCT_PATH = /^(?:\/[a-z]{2})?\/product\/([^/]+)\/?$/;
/** No product's slug, and refused without asking the API: its page is the 404 (`getProduct`). */
export const NO_PRODUCT_SLUG = '-';

/** The slugs of products the API has answered with, in this process. */
const known = new Set<string>();

export type ProductGate =
  /** A product, another page, or nobody can say: go on. */
  | { readonly open: true }
  /** No such product. */
  | { readonly open: false }
  /** This visitor has asked for too much. */
  | { readonly open: false; readonly retryAfter: string };

/**
 * Asks the API about a product page nobody has opened here yet, **as the visitor** (#586). The page
 * itself is shared, so its own requests carry no visitor and count against this server's IP (ADR
 * 0008): without this, one person requesting made-up addresses would use up that limit for
 * everyone. Here the API counts them against that person's (ADR 0024). Once a product is known, its
 * page costs nothing more.
 */
export async function productGate(
  pathname: string,
  incoming: Pick<Headers, 'get'>,
): Promise<ProductGate> {
  // All of it decoded, as Next.js finds the page: `/%70roduct/lon` is `/product/lon`.
  const segment = PRODUCT_PATH.exec(decoded(pathname))?.[1];
  if (segment === undefined) return { open: true };
  const slug = slugSchema.safeParse(segment);
  // Refused by the page without a request.
  if (!slug.success || known.has(slug.data)) return { open: true };

  const status = await statusOf(slug.data, incoming);
  if (status === 200) remember(slug.data);
  if (status === 404) return { open: false };
  if (typeof status === 'string') return { open: false, retryAfter: status };
  return { open: true };
}

/** The API's status, or for a 429 the seconds to wait; `undefined` for no answer. */
async function statusOf(
  slug: string,
  incoming: Pick<Headers, 'get'>,
): Promise<number | string | undefined> {
  const client = createApiClient({
    baseUrl: getConfig().API_URL,
    headers: clientHeaders(incoming),
  });
  try {
    const { response } = await client.GET('/store/products/{slug}', {
      params: { path: { slug }, query: { locale: 'uk' } },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: 'no-store',
    });
    if (response.status === 429) return response.headers.get('retry-after') ?? '60';
    return response.status;
  } catch {
    // The page has the last good answer, or shows the error itself.
    return undefined;
  }
}

function decoded(pathname: string): string {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname;
  }
}

function remember(slug: string): void {
  known.add(slug);
  for (const oldest of known) {
    if (known.size <= MAX_KNOWN) break;
    known.delete(oldest);
  }
}
