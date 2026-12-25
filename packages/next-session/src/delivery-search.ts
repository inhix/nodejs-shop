import 'server-only';
import type { ApiClient } from '@shop/api-client';
import {
  deliveryCityListSchema,
  pickupPointListSchema,
  storeCitySearchQuerySchema,
  storePickupPointListQuerySchema,
} from '@shop/contracts';

import { answer, problem, queryOf } from './route-answer.js';

/**
 * The delivery picker's search-as-you-type (#326, ADR 0028), for the checkout and the admin: read-only route handlers that check the
 * query with the contract, ask the API with the visitor's IP (so the API limits the visitor, not
 * this server), and let the browser keep the answer for five minutes: the directory changes
 * once a night.
 */

/** `GET /api/delivery/cities?q=…`: cities with a pickup point whose name starts with `q`. */
export async function searchCities(
  request: Request,
  getApiClient: () => Promise<ApiClient>,
): Promise<Response> {
  const query = storeCitySearchQuerySchema.safeParse(queryOf(request));
  if (!query.success) return problem(400, 'validation_error');
  const client = await getApiClient();
  return answer(deliveryCityListSchema, () =>
    client.GET('/store/delivery/cities', { params: { query: query.data } }),
  );
}

/** `GET /api/delivery/points?cityId=…`: a city's active branches and lockers, a page at a time. */
export async function listPoints(
  request: Request,
  getApiClient: () => Promise<ApiClient>,
): Promise<Response> {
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
