import type { StoreCategory } from '@shop/contracts';

import { categoryTree } from '../catalog/category-tree';

/**
 * The home page's categories (#392, decisions 3 and 7). The shop sells fabric first: a fabric
 * category gives way to its subcategories ("Льон", "Бавовна" instead of one "Тканини"), which
 * come before the other top-level categories. Categories with nothing to show are left out.
 */
export function homeCategories(categories: readonly StoreCategory[]): StoreCategory[] {
  const byId = new Map(categories.map((category) => [category.id, category]));
  const filled = (nodes: readonly { id: string }[]) =>
    nodes.flatMap((node) => {
      const category = byId.get(node.id);
      return category !== undefined && category.productCount > 0 ? [category] : [];
    });

  const fabrics: StoreCategory[] = [];
  const others: StoreCategory[] = [];
  for (const node of categoryTree(categories)) {
    const [category] = filled([node]);
    if (category === undefined) continue;
    if (category.measure !== 'length') {
      others.push(category);
      continue;
    }
    const children = filled(node.children);
    fabrics.push(...(children.length > 0 ? children : [category]));
  }
  return [...fabrics, ...others];
}
