import { searchCities } from '@shop/next-session/delivery-search';

import { getApiClient } from '../../../../api-client';

/** City search for the order page's delivery picker, the same as at checkout. */
export function GET(request: Request): Promise<Response> {
  return searchCities(request, getApiClient);
}
