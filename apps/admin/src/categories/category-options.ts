import type { SelectOption } from '@shop/ui';

import type { CategoryOption } from './category-tree';

/** A list's choices, each level of categories further right than the one above. */
export function categoryOptions(categories: readonly CategoryOption[]): SelectOption[] {
  return categories.map(({ id, name, level }) => ({ value: id, label: name, depth: level - 1 }));
}
