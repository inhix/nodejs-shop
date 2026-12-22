import { listPoints } from '../../../../checkout/delivery-search';

/** Pickup points of a city for the checkout's delivery picker (#326). */
export function GET(request: Request): Promise<Response> {
  return listPoints(request);
}
