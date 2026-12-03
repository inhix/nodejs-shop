import { MAX_CATEGORY_DEPTH } from '@shop/contracts';

export type CategoryMoveRefusal = 'category_cycle' | 'category_too_deep';

export interface CategoryMove {
  /** The category being placed and every category below it. */
  readonly subtreeIds: ReadonlySet<string>;
  /** Levels in that subtree, the category itself included (a leaf is 1). */
  readonly subtreeHeight: number;
  /** The new parent, or `null` for the top level. */
  readonly newParentId: string | null;
  /** Levels from the top down to the new parent, itself included (0 for the top level). */
  readonly newParentDepth: number;
}

/**
 * Why a category may not go under a new parent, or `undefined` if it may (#72): never inside
 * its own subtree, and never so that its deepest descendant ends up below the deepest level.
 */
export function categoryMoveRefusal(move: CategoryMove): CategoryMoveRefusal | undefined {
  // IDs from Postgres are lower case; requests are lower-cased too (#105), but compare as
  // Postgres does in case one is not.
  if (move.newParentId !== null && move.subtreeIds.has(move.newParentId.toLowerCase())) {
    return 'category_cycle';
  }
  if (move.newParentDepth + move.subtreeHeight > MAX_CATEGORY_DEPTH) {
    return 'category_too_deep';
  }
  return undefined;
}
