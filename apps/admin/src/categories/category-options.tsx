import type { CategoryOption } from './category-tree';

/** A select's choices, with a dash for each level a category is below the top. */
export function CategoryOptions({ options }: { options: readonly CategoryOption[] }) {
  return options.map(({ id, name, level }) => (
    <option key={id} value={id}>
      {`${'— '.repeat(level - 1)}${name}`}
    </option>
  ));
}
