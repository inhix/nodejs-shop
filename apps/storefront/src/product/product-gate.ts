import 'server-only';
import { clientHeaders, createApiClient } from '@shop/api-client';
import { slugSchema } from '@shop/contracts';
import { z } from 'zod';

import { catalogChanges } from '../catalog-changes';
import { getConfig } from '../config';
import { PUBLIC_REVALIDATE_SECONDS } from '../public-api-client';

/** A page waits at most this long for the answer; after that it is rendered without one. */
const TIMEOUT_MS = 2_000;
/** An address is asked about again after this long: the product may have moved or gone (#626). */
const KNOWN_FOR_MS = PUBLIC_REVALIDATE_SECONDS * 1000;
/** More products than the shop will have soon; a slug is a few dozen bytes. */
const MAX_KNOWN = 20_000;

const PRODUCT_PATH = /^((?:\/[a-z]{2})?\/product\/)([^/]+)\/?$/;
/** No product's slug, and refused without asking the API: its page is the 404 (`getProduct`). */
export const NO_PRODUCT_SLUG = '-';

/**
 * The slugs of products the API has answered with, in this process: when (`Date.now()`), and at
 * which `catalogChanges()`, as staff may have moved or deleted one since (#643).
 */
const known = new Map<string, { readonly askedAt: number; readonly changes: number }>();

export type ProductGate =
  /** A product, another page, or nobody can say: go on. */
  | { readonly open: true }
  /** The product has another address now: this path. */
  | { readonly open: false; readonly movedTo: string }
  /** No such product. */
  | { readonly open: false }
  /** This visitor has asked for too much. */
  | { readonly open: false; readonly retryAfter: string };

/**
 * Asks the API about a product page nobody has opened here yet, **as the visitor** (#586). The page
 * itself is shared, so its own requests carry no visitor and count against this server's IP (ADR
 * 0008): without this, one person requesting made-up addresses would use up that limit for
 * everyone. Here the API counts them against that person's (ADR 0024). Once a product is known, its
 * page costs one request in five minutes.
 */
export async function productGate(
  pathname: string,
  incoming: Pick<Headers, 'get'>,
): Promise<ProductGate> {
  // All of it decoded, as Next.js finds the page: `/%70roduct/lon` is `/product/lon`.
  const [, folder, segment] = PRODUCT_PATH.exec(decoded(pathname)) ?? [];
  if (folder === undefined || segment === undefined) return { open: true };
  const slug = slugSchema.safeParse(segment);
  // Refused by the page without a request.
  if (!slug.success) return { open: true };
  const changes = catalogChanges();
  const seen = known.get(slug.data);
  if (seen?.changes === changes && Date.now() - seen.askedAt < KNOWN_FOR_MS) return { open: true };

  const answer = await ask(slug.data, incoming);
  if (answer.kind === 'found') {
    if (answer.slug !== slug.data) return { open: false, movedTo: `${folder}${answer.slug}` };
    remember(slug.data, changes);
  }
  if (answer.kind === 'none') return { open: false };
  // A product seen before is still shown to a visitor past their limit: its page is kept.
  if (answer.kind === 'limited' && seen === undefined) {
    return { open: false, retryAfter: answer.retryAfter };
  }
  return { open: true };
}

type Answer =
  /** The product, with its address now. */
  | { readonly kind: 'found'; readonly slug: string }
  | { readonly kind: 'none' }
  | { readonly kind: 'limited'; readonly retryAfter: string }
  /** No answer, or one that says nothing about the product. */
  | { readonly kind: 'unknown' };

async function ask(slug: string, incoming: Pick<Headers, 'get'>): Promise<Answer> {
  const client = createApiClient({
    baseUrl: getConfig().API_URL,
    headers: clientHeaders(incoming),
  });
  try {
    const { data, response } = await client.GET('/store/products/{slug}', {
      params: { path: { slug }, query: { locale: 'uk' } },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: 'no-store',
    });
    if (response.status === 404) return { kind: 'none' };
    if (response.status === 429) {
      return { kind: 'limited', retryAfter: response.headers.get('retry-after') ?? '60' };
    }
    const found = z.object({ slug: slugSchema }).safeParse(data);
    return found.success ? { kind: 'found', slug: found.data.slug } : { kind: 'unknown' };
  } catch {
    // The page has the last good answer, or shows the error itself.
    return { kind: 'unknown' };
  }
}

function decoded(pathname: string): string {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname;
  }
}

function remember(slug: string, changes: number): void {
  // Set again, it moves to the end: the first ones are the oldest.
  known.delete(slug);
  known.set(slug, { askedAt: Date.now(), changes });
  for (const oldest of known.keys()) {
    if (known.size <= MAX_KNOWN) break;
    known.delete(oldest);
  }
}
