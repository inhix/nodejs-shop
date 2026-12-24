'use server';

import { adminCategoryListSchema, uuidInputSchema } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { refresh } from 'next/cache';
import { z } from 'zod';

import { getApiClient } from '../api-client';
import { orderProblemOf } from './category-order-state';
import type { CategoryOrderState } from './category-order-state';
import { movedOrder, MOVES } from './category-tree';

/** The pressed button's value: `up:<id>` or `down:<id>`. */
const pressedSchema = z
  .string()
  .transform((value) => value.split(':'))
  .pipe(z.tuple([z.enum(MOVES), uuidInputSchema]));

/**
 * Moves a category one place among its siblings (#442). The place is worked out from the list as
 * it is now, not as the page showed it, so a press never undoes a colleague's change.
 */
export async function moveCategory(
  _previous: CategoryOrderState,
  form: FormData,
): Promise<CategoryOrderState> {
  const pressed = pressedSchema.safeParse(form.get('move'));
  if (!pressed.success) return { problem: 'generic' };
  const [move, id] = pressed.data;

  const client = await getApiClient();
  const list = await load(adminCategoryListSchema, () => client.GET('/admin/categories'));
  if (!list.ok) return { problem: orderProblemOf(list.error.code) };
  const { items } = list.data;
  const category = items.find((item) => item.id === id);
  if (category === undefined) {
    refresh();
    return { problem: 'categories_changed' };
  }
  const order = movedOrder(items, category, move);
  if (order === null) {
    refresh();
    return { edge: category.name.uk };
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
