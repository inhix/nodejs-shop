import { listPoints } from '@shop/next-session/delivery-search';

import { getApiClient } from '../../../../api-client';

/** Pickup points of a city for the checkout's delivery picker (#326). */
export function GET(request: Request): Promise<Response> {
  return listPoints(request, getApiClient);
}
