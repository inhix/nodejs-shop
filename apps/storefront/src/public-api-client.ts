import 'server-only';
import { createApiClient } from '@shop/api-client';
import type { ApiClient } from '@shop/api-client';

import { getConfig } from './config';

/**
 * How long Next.js keeps a public API answer, in seconds. Five minutes: a new price or stock
 * status shows on the product page within that time, while a page viewed by many customers
 * costs the API one request per language every five minutes. Checkout always reads fresh
 * prices from the API, so a stale page can never charge an old price. A page's own
 * `export const revalidate` must repeat this number: Next.js reads that export as a literal.
 */
export const PUBLIC_REVALIDATE_SECONDS = 300;

/**
 * An API client for public data that is the same for every visitor (catalog, product pages),
 * whose answers Next.js caches for `PUBLIC_REVALIDATE_SECONDS` (ADR 0008, Amendments). Unlike
 * `getApiClient()` it reads no request headers or cookies, so a page that uses only this client
 * can be generated once and revalidated (ISR).
 *
 * It sends no session and no `X-Forwarded-For`: the API counts these requests against this
 * server's own IP. Never use it for anything that depends on who is asking.
 */
export function getPublicApiClient(): ApiClient {
  return createApiClient({
    baseUrl: getConfig().API_URL,
    // openapi-fetch builds a `Request`; Next.js reads its caching options from the second
    // argument of `fetch`, so they are added here. Only 200 answers are cached.
    fetch: (request: Request) =>
      fetch(request, { next: { revalidate: PUBLIC_REVALIDATE_SECONDS } }),
  });
}
