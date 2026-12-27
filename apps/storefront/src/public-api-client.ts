import 'server-only';
import { createApiClient } from '@shop/api-client';
import type { ApiClient } from '@shop/api-client';

import { getConfig } from './config';
import { isOutage, LastAnswers, toResponse } from './last-answers';

/**
 * How long a public API answer is shown, in seconds, unless staff change it sooner (#643). Five
 * minutes: a new price or stock status shows within that time, while a page viewed by many customers costs the API one request per
 * language every five minutes. `expireTime` in `next.config.ts` is the same number, so a page
 * nobody visited for longer is made again before it is shown (#432, Q3). Checkout always reads
 * fresh prices from the API, so an old page can never charge an old price. A page's own
 * `export const revalidate` must repeat this number: Next.js reads that export as a literal.
 */
export const PUBLIC_REVALIDATE_SECONDS = 300;

/** On every answer Next.js keeps, to drop them all at once (#643). */
export const CATALOG_TAG = 'catalog';

/** On a product's own answer, and so on its page. */
export function productTag(slug: string): string {
  return `product:${slug}`;
}

const PRODUCT_ADDRESS = /\/store\/products\/([^/]+)$/;

function tagsOf(request: Request): string[] {
  const slug = PRODUCT_ADDRESS.exec(new URL(request.url).pathname)?.[1];
  return slug === undefined ? [CATALOG_TAG] : [CATALOG_TAG, productTag(slug)];
}

const answers = new LastAnswers();

/**
 * An API client for pages Next.js keeps (ISR: the product page), with public data that is the
 * same for every visitor (ADR 0008, Amendments). Unlike `getApiClient()` it reads no request
 * headers or cookies, so a page that uses only this client can be generated once and
 * revalidated. Pages and handlers that render per request use `getKeptApiClient()`.
 *
 * It sends no session and no `X-Forwarded-For`: the API counts these requests against this
 * server's own IP. Never use it for anything that depends on who is asking.
 */
export function getPublicApiClient(): ApiClient {
  return createApiClient({ baseUrl: getConfig().API_URL, fetch: cachedFetch });
}

/**
 * openapi-fetch builds a `Request`; Next.js reads its caching options from the second argument
 * of `fetch`, so they are added here. Only 200 answers are cached. When the API is down, the
 * last good answer is used, whatever its age: an old page is better than an error page. Next.js
 * cannot do that itself: it skips its `fetch` cache while it remakes a page past `expireTime`.
 */
async function cachedFetch(request: Request): Promise<Response> {
  const last = answers.last(request);
  try {
    const answer = await answers.ask(request, {
      next: { revalidate: PUBLIC_REVALIDATE_SECONDS, tags: tagsOf(request) },
    });
    return toResponse(last !== undefined && isOutage(answer) ? last : answer);
  } catch (error) {
    if (last === undefined) throw error;
    return toResponse(last);
  }
}
