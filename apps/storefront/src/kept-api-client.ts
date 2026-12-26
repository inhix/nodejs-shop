import 'server-only';
import { createApiClient } from '@shop/api-client';
import type { ApiClient } from '@shop/api-client';

import { getConfig } from './config';
import { isOutage, LastAnswers, toResponse } from './last-answers';
import type { Answer } from './last-answers';
import { PUBLIC_REVALIDATE_SECONDS } from './public-api-client';

const FRESH_MS = PUBLIC_REVALIDATE_SECONDS * 1000;
/** After a failed refresh the old answer is shown this long before the next try. */
const RETRY_MS = 30_000;

const answers = new LastAnswers();
/** When to replace an answer (`Date.now()`); forgotten with the answer. */
const refreshAt = new WeakMap<Answer, number>();
/** Refreshes under way, so visitors who arrive together cost the API one request. */
const asking = new Map<string, Promise<Answer>>();

/**
 * An API client for public data on what renders per request: the home page, the header's
 * categories and popular searches, the sitemap (ADR 0008, Amendments). It keeps each answer in
 * this process for five minutes, then waits for a new one; while the API is down it goes on
 * with the last. Next.js's own `fetch` cache would show the old answer once more to whoever
 * comes first after a quiet night (#432, Q3).
 *
 * Like `getPublicApiClient()`, never for anything that depends on who is asking.
 */
export function getKeptApiClient(): ApiClient {
  return createApiClient({
    baseUrl: getConfig().API_URL,
    fetch: async (request: Request) => toResponse(await keptAnswer(request)),
  });
}

async function keptAnswer(request: Request): Promise<Answer> {
  const key = request.url;
  const last = answers.last(request);
  if (last !== undefined && Date.now() < (refreshAt.get(last) ?? 0)) return last;

  let pending = asking.get(key);
  if (pending === undefined) {
    pending = refresh(request).finally(() => asking.delete(key));
    asking.set(key, pending);
  }
  return pending;
}

async function refresh(request: Request): Promise<Answer> {
  const last = answers.last(request);
  try {
    const answer = await answers.ask(request, { cache: 'no-store' });
    if (answer.status === 200) refreshAt.set(answer, Date.now() + FRESH_MS);
    if (last === undefined || !isOutage(answer)) return answer;
  } catch (error) {
    if (last === undefined) throw error;
  }
  refreshAt.set(last, Date.now() + RETRY_MS);
  return last;
}
