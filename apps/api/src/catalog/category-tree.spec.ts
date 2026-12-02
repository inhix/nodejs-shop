import { describe, expect, it } from 'vitest';

import { categoryMoveRefusal } from './category-tree.js';

describe('categoryMoveRefusal', () => {
  const leaf = { subtreeIds: new Set(['leaf']), subtreeHeight: 1 };

  it('allows a new category at the top or under a level-3 parent', () => {
    expect(categoryMoveRefusal({ ...leaf, newParentId: null, newParentDepth: 0 })).toBeUndefined();
    expect(categoryMoveRefusal({ ...leaf, newParentId: 'p', newParentDepth: 3 })).toBeUndefined();
  });

  it('refuses a fifth level', () => {
    expect(categoryMoveRefusal({ ...leaf, newParentId: 'p', newParentDepth: 4 })).toBe(
      'category_too_deep',
    );
  });

  it('counts the whole subtree that moves along', () => {
    const twoLevels = { subtreeIds: new Set(['a', 'b']), subtreeHeight: 2 };
    expect(
      categoryMoveRefusal({ ...twoLevels, newParentId: 'p', newParentDepth: 2 }),
    ).toBeUndefined();
    expect(categoryMoveRefusal({ ...twoLevels, newParentId: 'p', newParentDepth: 3 })).toBe(
      'category_too_deep',
    );
  });

  it('refuses a move under itself or its own descendants', () => {
    const subtree = { subtreeIds: new Set(['a', 'b', 'c']), subtreeHeight: 3 };
    expect(categoryMoveRefusal({ ...subtree, newParentId: 'a', newParentDepth: 1 })).toBe(
      'category_cycle',
    );
    expect(categoryMoveRefusal({ ...subtree, newParentId: 'c', newParentDepth: 3 })).toBe(
      'category_cycle',
    );
  });
});
