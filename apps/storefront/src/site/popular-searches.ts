import 'server-only';
import { storeLocaleQuerySchema, storePopularSearchesSchema } from '@shop/contracts';

import { getKeptApiClient } from '../kept-api-client';
import { answer, problem, queryOf } from '@shop/next-session/route-answer';

/**
 * `GET /api/popular-searches?locale=uk|en`: "Часто шукають" for the empty search panel (#395).
 * The same for everyone, so through the kept answers of the public client, like the categories.
 */
export async function listPopularSearches(request: Request): Promise<Response> {
  const query = storeLocaleQuerySchema.safeParse(queryOf(request));
  if (!query.success) return problem(400, 'validation_error');
  return answer(storePopularSearchesSchema, () =>
    getKeptApiClient().GET('/store/popular-searches', { params: { query: query.data } }),
  );
}
