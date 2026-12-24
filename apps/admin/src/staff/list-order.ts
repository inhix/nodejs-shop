import { uuidInputSchema } from '@shop/contracts';
import { z } from 'zod';

/** Lists staff put in order by dragging or with buttons: categories (#442), photos (#466). */

export const MOVES = ['up', 'down'] as const;
export type Move = (typeof MOVES)[number];

/** Dropped before another item, or last (`null`). */
export interface Drop {
  readonly id: string;
  readonly beforeId: string | null;
}

/** A pressed button, `up:<id>` or `down:<id>`, or a drop: `before:<id>:<other>`, `last:<id>`. */
export const pressedSchema = z
  .string()
  .transform((value) => value.split(':'))
  .pipe(
    z.union([
      z.tuple([z.enum(MOVES), uuidInputSchema]),
      z.tuple([z.literal('last'), uuidInputSchema]),
      z.tuple([z.literal('before'), uuidInputSchema, uuidInputSchema]),
    ]),
  );

/** What a drop sends, as `pressedSchema` reads it. */
export function pressOf({ id, beforeId }: Drop): string {
  return beforeId === null ? `last:${id}` : `before:${id}:${beforeId}`;
}

/** The order after moving an item one place; `null` at the edge. */
export function movedIds(ids: readonly string[], id: string, move: Move): string[] | null {
  const from = ids.indexOf(id);
  const to = move === 'up' ? from - 1 : from + 1;
  const neighbour = ids[to];
  if (from === -1 || neighbour === undefined) return null;
  return ids.with(from, neighbour).with(to, id);
}

/** The order after a drop; `null` if the item it was dropped before is gone. */
export function droppedIds(ids: readonly string[], { id, beforeId }: Drop): string[] | null {
  const rest = ids.filter((other) => other !== id);
  const place = beforeId === null ? rest.length : rest.indexOf(beforeId);
  return place === -1 ? null : rest.toSpliced(place, 0, id);
}

/** The list as it will be after a drop, to show until the shop has saved it. */
export function withDrop<T extends { readonly id: string }>(
  items: readonly T[],
  drop: Drop,
): readonly T[] {
  const item = items.find(({ id }) => id === drop.id);
  const rest = items.filter(({ id }) => id !== drop.id);
  const place =
    drop.beforeId === null ? rest.length : rest.findIndex(({ id }) => id === drop.beforeId);
  return item === undefined || place === -1 ? items : rest.toSpliced(place, 0, item);
}
