import type { Category } from '@shop/contracts';

export interface CategoryNode extends Category {
  children: CategoryNode[];
}

/**
 * Nests the flat category list by `parentId`, each level in `sortOrder`. A category whose parent
 * is not in the list shows at the top level rather than disappearing.
 */
export function categoryTree(categories: readonly Category[]): CategoryNode[] {
  const nodes = new Map(categories.map((c) => [c.id, { ...c, children: [] as CategoryNode[] }]));
  const roots: CategoryNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.parentId === null ? undefined : nodes.get(node.parentId);
    (parent?.children ?? roots).push(node);
  }
  const sort = (level: CategoryNode[]): CategoryNode[] => {
    level.sort((a, b) => a.sortOrder - b.sortOrder);
    level.forEach((node) => sort(node.children));
    return level;
  };
  return sort(roots);
}
