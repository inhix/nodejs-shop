import { MAX_CATEGORY_DEPTH } from '@shop/contracts';
import type { AdminCategoryListItem } from '@shop/contracts';

import { droppedIds, movedIds } from '../staff/list-order';
import type { Move } from '../staff/list-order';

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

export interface CategoryOption {
  readonly id: string;
  readonly name: string;
  /** From 1, the top level. */
  readonly level: number;
}

/** Every category to choose from, in tree order. */
export function categoryOptions(items: readonly AdminCategoryListItem[]): CategoryOption[] {
  const visit = (nodes: readonly CategoryNode[], level: number): CategoryOption[] =>
    nodes.flatMap(({ category, children }) => [
      { id: category.id, name: category.name.uk, level },
      ...visit(children, level + 1),
    ]);
  return visit(categoryTree(items), 1);
}

/**
 * The categories another one can be put under, in tree order: not itself or what is below it,
 * and none so deep that it, with everything below it, would pass the depth limit.
 */
export function parentOptions(
  items: readonly AdminCategoryListItem[],
  movingId?: string,
): CategoryOption[] {
  const options: CategoryOption[] = [];
  let height = 1;
  const visit = (nodes: readonly CategoryNode[], level: number) => {
    for (const { category, children } of nodes) {
      if (category.id === movingId) {
        height = heightOf(children) + 1;
      } else {
        options.push({ id: category.id, name: category.name.uk, level });
        visit(children, level + 1);
      }
    }
  };
  visit(categoryTree(items), 1);
  return options.filter((option) => option.level + height <= MAX_CATEGORY_DEPTH);
}

function heightOf(nodes: readonly CategoryNode[]): number {
  return Math.max(0, ...nodes.map((node) => heightOf(node.children) + 1));
}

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
  const ids = movedIds(siblingIds(items, parentId), category.id, move);
  return ids === null ? null : { parentId, ids, place: ids.indexOf(category.id) + 1 };
}

/** The order after dropping a category before a sibling, or last; `null` if that one is gone. */
export function droppedOrder(
  items: readonly AdminCategoryListItem[],
  category: AdminCategoryListItem,
  beforeId: string | null,
): MovedOrder | null {
  const { parentId } = category;
  const ids = droppedIds(siblingIds(items, parentId), { id: category.id, beforeId });
  return ids === null ? null : { parentId, ids, place: ids.indexOf(category.id) + 1 };
}

function siblingIds(items: readonly AdminCategoryListItem[], parentId: string | null): string[] {
  return items.filter((item) => item.parentId === parentId).map((item) => item.id);
}
