import { listPoints } from '@shop/next-session/delivery-search';

import { getApiClient } from '../../../../api-client';

/** Pickup points of a city for the order page's delivery picker, the same as at checkout. */
export function GET(request: Request): Promise<Response> {
  return listPoints(request, getApiClient);
}
