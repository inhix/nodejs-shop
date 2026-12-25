import 'server-only';
import { storeSuggestionsQuerySchema, storeSuggestionsSchema } from '@shop/contracts';

import { getApiClient } from '../api-client';
import { answer, problem, queryOf } from '@shop/next-session/route-answer';

/**
 * `GET /api/suggestions?q=…&locale=uk|en` for the search panel (#395). Asked with the visitor's
 * IP, so the API limits the visitor, not this server.
 */
export async function suggest(request: Request): Promise<Response> {
  const query = storeSuggestionsQuerySchema.safeParse(queryOf(request));
  if (!query.success) return problem(400, 'validation_error');
  const client = await getApiClient();
  return answer(storeSuggestionsSchema, () =>
    client.GET('/store/suggestions', { params: { query: query.data } }),
  );
}
