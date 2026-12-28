import 'server-only';
import { clientHeaders, createApiClient } from '@shop/api-client';
import type { ApiClient } from '@shop/api-client';
import { dropExpiredSession, getSessionToken } from '@shop/next-session/session';
import { sessionFetch } from '@shop/next-session/session-fetch';
import { headers } from 'next/headers';

import { getConfig } from './config';
import { reportingNoAnswer } from './report-error';

/**
 * The API client for the request being rendered. It sends the browser's IP on in
 * `X-Forwarded-For` (ADR 0024, #136), so the API's per-IP limits count each customer, not this
 * server, and the session cookie's token as a bearer token (ADR 0012). Reading the request's
 * headers and cookies makes the caller render per request.
 */
export async function getApiClient(options: ApiClientOptions = {}): Promise<ApiClient> {
  // First: it marks the page as rendered per request, so the build never reads the config.
  const incoming = await headers();
  const token = options.sessionToken ?? (await getSessionToken());
  const send = sessionFetch(token, dropExpiredSession);
  return createApiClient({
    baseUrl: getConfig().API_URL,
    headers: clientHeaders(incoming),
    fetch: (request) => reportingNoAnswer(() => send(request)),
  });
}

export interface ApiClientOptions {
  /**
   * The session to act in, instead of the request's cookie: a sign-in action uses the session
   * it just received, which the request's cookies do not hold yet.
   */
  sessionToken?: string;
}
