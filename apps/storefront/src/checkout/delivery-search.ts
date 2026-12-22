import 'server-only';
import {
  deliveryCityListSchema,
  pickupPointListSchema,
  storeCitySearchQuerySchema,
  storePickupPointListQuerySchema,
} from '@shop/contracts';
import type { z } from 'zod';

import { getApiClient } from '../api-client';
import { load } from '@shop/next-session/api-result';

/**
 * The checkout's search-as-you-type (#326, ADR 0028): read-only route handlers that check the
 * query with the contract, ask the API with the visitor's IP (so the API limits the visitor, not
 * this server), and let the browser keep the answer for five minutes: the directory changes
 * once a night.
 */
const CACHE_CONTROL = 'private, max-age=300';

/** `GET /api/delivery/cities?q=…`: cities with a pickup point whose name starts with `q`. */
export async function searchCities(request: Request): Promise<Response> {
  const query = storeCitySearchQuerySchema.safeParse(queryOf(request));
  if (!query.success) return problem(400, 'validation_error');
  const client = await getApiClient();
  return answer(deliveryCityListSchema, () =>
    client.GET('/store/delivery/cities', { params: { query: query.data } }),
  );
}

/** `GET /api/delivery/points?cityId=…`: a city's active branches and lockers, a page at a time. */
export async function listPoints(request: Request): Promise<Response> {
  const query = storePickupPointListQuerySchema.safeParse(queryOf(request));
  if (!query.success) return problem(400, 'validation_error');
  // The contract parses `cod` into a boolean; the API's query takes the string again.
  const { cod, ...rest } = query.data;
  const apiQuery =
    cod === undefined ? rest : { ...rest, cod: cod ? ('true' as const) : ('false' as const) };
  const client = await getApiClient();
  return answer(pickupPointListSchema, () =>
    client.GET('/store/delivery/points', { params: { query: apiQuery } }),
  );
}

function queryOf(request: Request): Record<string, string> {
  return Object.fromEntries(new URL(request.url).searchParams);
}

async function answer<T>(
  schema: z.ZodType<T>,
  call: () => Promise<{ data?: unknown; error?: unknown; response: Response }>,
): Promise<Response> {
  const loaded = await load(schema, call);
  if (!loaded.ok) {
    // No answer is 503; an answer that broke the contract arrives as a 2xx and is the API's
    // fault, so 502, never a 2xx with an error.
    const status = loaded.error.status ?? 503;
    return problem(status >= 400 ? status : 502, loaded.error.code);
  }
  return Response.json(loaded.data, { headers: { 'cache-control': CACHE_CONTROL } });
}

/** Codes only, never the API's text: the page translates them. Never cached. */
function problem(status: number, code: string): Response {
  return Response.json({ code }, { status, headers: { 'cache-control': 'no-store' } });
}
