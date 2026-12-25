import { searchCities } from '@shop/next-session/delivery-search';

import { getApiClient } from '../../../../api-client';

/** City search for the checkout's delivery picker (#326). */
export function GET(request: Request): Promise<Response> {
  return searchCities(request, getApiClient);
}
