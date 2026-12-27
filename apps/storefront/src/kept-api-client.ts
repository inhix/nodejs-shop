import 'server-only';
import { createApiClient } from '@shop/api-client';
import type { ApiClient } from '@shop/api-client';

import { catalogChanges } from './catalog-changes';
import { getConfig } from './config';
import { isOutage, LastAnswers, toResponse } from './last-answers';
import type { Answer } from './last-answers';
import { PUBLIC_REVALIDATE_SECONDS } from './public-api-client';

const FRESH_MS = PUBLIC_REVALIDATE_SECONDS * 1000;
/** After a failed refresh the old answer is shown this long before the next try. */
const RETRY_MS = 30_000;

const answers = new LastAnswers();
/** Until when an answer is shown (`Date.now()`), and at which `catalogChanges()` it was asked for. */
interface Freshness {
  readonly until: number;
  readonly changes: number;
}
/** Forgotten with the answer. */
const freshness = new WeakMap<Answer, Freshness>();
/** Refreshes under way, so visitors who arrive together cost the API one request. */
const asking = new Map<string, Promise<Answer>>();

/**
 * An API client for public data on what renders per request: the home page, the header's
 * categories and popular searches, the sitemap (ADR 0008, Amendments). It keeps each answer in
 * this process for five minutes, or until staff change the catalog (#643), then waits for a new
 * one; while the API is down it goes on with the last. Next.js's own `fetch` cache would show the old answer once more to whoever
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
  const changes = catalogChanges();
  const last = answers.last(request);
  const fresh = last === undefined ? undefined : freshness.get(last);
  if (last !== undefined && fresh?.changes === changes && Date.now() < fresh.until) return last;

  // A request sent before the change may bring the old answer: nobody who comes after it waits
  // for that one.
  const key = `${String(changes)} ${request.url}`;

  let pending = asking.get(key);
  if (pending === undefined) {
    pending = refresh(request, changes).finally(() => asking.delete(key));
    asking.set(key, pending);
  }
  return pending;
}

async function refresh(request: Request, changes: number): Promise<Answer> {
  const last = answers.last(request);
  try {
    const answer = await answers.ask(request, { cache: 'no-store' });
    if (answer.status === 200) freshness.set(answer, { until: Date.now() + FRESH_MS, changes });
    if (last === undefined || !isOutage(answer)) return answer;
  } catch (error) {
    if (last === undefined) throw error;
  }
  freshness.set(last, { until: Date.now() + RETRY_MS, changes });
  return last;
}
