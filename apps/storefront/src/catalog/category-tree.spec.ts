import type { Category } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import { categoryTree } from './category-tree';

function category(id: string, parentId: string | null, sortOrder: number): Category {
  return { id, parentId, slug: `c-${id}`, name: id, sortOrder };
}

/** The tree as nested ids, for readable expectations. */
function ids(nodes: ReturnType<typeof categoryTree>): unknown[] {
  return nodes.map((node) => (node.children.length > 0 ? [node.id, ids(node.children)] : node.id));
}

describe('categoryTree', () => {
  it('nests categories by parent, each level in sort order', () => {
    const tree = categoryTree([
      category('shoes', null, 2),
      category('boots', 'shoes', 1),
      category('clothes', null, 1),
      category('sneakers', 'shoes', 0),
    ]);
    expect(ids(tree)).toEqual(['clothes', ['shoes', ['sneakers', 'boots']]]);
  });

  it('shows a category whose parent is missing at the top level', () => {
    expect(ids(categoryTree([category('orphan', 'gone', 0)]))).toEqual(['orphan']);
  });
});
