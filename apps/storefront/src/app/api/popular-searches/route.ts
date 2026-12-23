import { listPopularSearches } from '../../../site/popular-searches';

/** "Часто шукають" for the search panel (#395). */
export function GET(request: Request): Promise<Response> {
  return listPopularSearches(request);
}
