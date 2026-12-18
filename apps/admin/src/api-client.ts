import 'server-only';
import { clientIpHeaders, createApiClient } from '@shop/api-client';
import type { ApiClient } from '@shop/api-client';
import { headers } from 'next/headers';

import { getConfig } from './config';

/**
 * The API client for the request being rendered. It sends the browser's IP on in
 * `X-Forwarded-For` (ADR 0024, #136), so the API's per-IP limits count each customer, not this
 * server. Reading the request's headers makes the caller render per request.
 */
export async function getApiClient(): Promise<ApiClient> {
  // First: it marks the page as rendered per request, so the build never reads the config.
  const incoming = await headers();
  return createApiClient({ baseUrl: getConfig().API_URL, headers: clientIpHeaders(incoming) });
}
