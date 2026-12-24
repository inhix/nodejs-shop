import type { AdminCategoryListItem } from '@shop/contracts';

export interface CategoryNode {
  readonly category: AdminCategoryListItem;
  readonly children: readonly CategoryNode[];
  /** Its own products and those of every category below it. */
  readonly totalProducts: number;
}

/** The API's flat list, already in order, as a tree. */
export function categoryTree(
  items: readonly AdminCategoryListItem[],
  parentId: string | null = null,
): CategoryNode[] {
  return items
    .filter((item) => item.parentId === parentId)
    .map((category) => {
      const children = categoryTree(items, category.id);
      const below = children.reduce((sum, child) => sum + child.totalProducts, 0);
      return { category, children, totalProducts: category.productCount + below };
    });
}

export const MOVES = ['up', 'down'] as const;
export type Move = (typeof MOVES)[number];

export interface MovedOrder {
  readonly parentId: string | null;
  readonly ids: readonly string[];
  /** The category's new place, from 1. */
  readonly place: number;
}

/** The order after moving a category one place among its siblings; `null` at the edge. */
export function movedOrder(
  items: readonly AdminCategoryListItem[],
  category: AdminCategoryListItem,
  move: Move,
): MovedOrder | null {
  const { parentId } = category;
  const ids = items.filter((item) => item.parentId === parentId).map((item) => item.id);
  const from = ids.indexOf(category.id);
  const to = move === 'up' ? from - 1 : from + 1;
  const neighbour = ids[to];
  if (neighbour === undefined) return null;
  ids[from] = neighbour;
  ids[to] = category.id;
  return { parentId, ids, place: to + 1 };
}
