import type { CatalogQuery } from './catalog-params';

/** What of an `<input>` the filters form reads and sets. */
type Field = Pick<HTMLInputElement, 'type' | 'name' | 'value' | 'checked'>;

/**
 * Brings the filters form's fields in line with the address, except the one being typed in, and
 * says whether what is typed there still has to be applied. A price typed while an earlier
 * filter loads is not in the new address yet (#432, Q4).
 */
export function syncFilterFields(
  fields: Iterable<Field>,
  state: CatalogQuery,
  { focused, dirty }: { focused: unknown; dirty: boolean },
): boolean {
  let typing = false;
  for (const field of fields) {
    const value = state[field.name];
    const values = value === undefined ? [] : Array.isArray(value) ? value : [value];
    if (field.type === 'checkbox') field.checked = values.includes(field.value);
    else if (dirty && field === focused) typing = true;
    else if (field.type !== 'hidden') field.value = values[0] ?? '';
  }
  return typing;
}
