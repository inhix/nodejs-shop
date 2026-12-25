/** The header search's field. */
export interface SearchField {
  readonly text: string;
  /** The search in the address when `text` was last brought in line with it. */
  readonly query: string;
  /** The customer typed since the last search, and is still in the field. */
  readonly typed: boolean;
}

/**
 * The field after a navigation: it shows the new address's search, unless the customer is typing
 * the next one while this one loaded (#432, Q11).
 */
export function followQuery(field: SearchField, query: string): SearchField {
  return { ...field, query, text: field.typed ? field.text : query };
}
