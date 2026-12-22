import { listProducts } from '../../../catalog/product-list';

/** The catalog's next page for "Показати ще" (#359). */
export function GET(request: Request): Promise<Response> {
  return listProducts(request);
}
