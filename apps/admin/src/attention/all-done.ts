import type { AdminOrderList, AttentionList } from '@shop/contracts';
import type { Loaded } from '@shop/next-session/api-result';

import { isFiltered } from '../orders/list-query';
import type { OrdersView } from '../orders/list-query';

/**
 * Whether the orders page may say "all done" (#477 V3): no order waits for staff, and nothing is in
 * the attention list either. That list is asked for only then, and an unknown answer is a no.
 */
export async function allDone(
  view: OrdersView,
  orders: Loaded<AdminOrderList>,
  attention: () => Promise<Loaded<AttentionList>>,
): Promise<boolean> {
  if (view.view !== 'action' || isFiltered(view) || view.cursor !== undefined) return false;
  if (!orders.ok || orders.data.items.length > 0) return false;
  const waiting = await attention();
  return waiting.ok && waiting.data.items.length === 0;
}
