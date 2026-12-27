import { refreshShop } from '../../../shop-refresh';

/** The worker's message that staff changed the catalog (#643, `SHOP_REFRESH_PATH`). */
export function POST(request: Request): Promise<Response> {
  return refreshShop(request);
}
