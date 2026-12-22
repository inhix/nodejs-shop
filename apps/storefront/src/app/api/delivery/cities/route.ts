import { searchCities } from '../../../../checkout/delivery-search';

/** City search for the checkout's delivery picker (#326). */
export function GET(request: Request): Promise<Response> {
  return searchCities(request);
}
