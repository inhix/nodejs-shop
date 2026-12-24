'use server';

import { adminCategoryListSchema } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { refresh } from 'next/cache';

import { getApiClient } from '../api-client';
import { pressedSchema } from '../staff/list-order';
import { orderProblemOf } from './category-order-state';
import type { CategoryOrderState } from './category-order-state';
import { droppedOrder, movedOrder } from './category-tree';

/**
 * Moves a category among its siblings: one place (#442), or to where it was dropped (#450). The
 * new order is worked out from the list as it is now, not as the page showed it, so a move never
 * undoes a colleague's change.
 */
export async function moveCategory(
  _previous: CategoryOrderState,
  form: FormData,
): Promise<CategoryOrderState> {
  const pressed = pressedSchema.safeParse(form.get('move'));
  if (!pressed.success) return { problem: 'generic' };
  const [move, id, beforeId = null] = pressed.data;

  const client = await getApiClient();
  const list = await load(adminCategoryListSchema, () => client.GET('/admin/categories'));
  if (!list.ok) return { problem: orderProblemOf(list.error.code) };
  const { items } = list.data;
  const category = items.find((item) => item.id === id);
  if (category === undefined) {
    refresh();
    return { problem: 'categories_changed' };
  }
  const dropped = move === 'last' || move === 'before';
  const order = dropped
    ? droppedOrder(items, category, beforeId)
    : movedOrder(items, category, move);
  if (order === null) {
    refresh();
    return dropped ? { problem: 'categories_changed' } : { edge: category.name.uk };
  }
  const saved = await load(adminCategoryListSchema, () =>
    client.PUT('/admin/categories/order', {
      body: { parentId: order.parentId, ids: [...order.ids] },
    }),
  );
  refresh();
  if (!saved.ok) return { problem: orderProblemOf(saved.error.code) };
  return { moved: { name: category.name.uk, place: order.place, count: order.ids.length } };
}
