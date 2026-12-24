/** The API's refusals staff can do something about; any other is `generic`. */
const PROBLEMS = ['categories_changed', 'forbidden', 'unavailable'] as const;

export type OrderProblem = (typeof PROBLEMS)[number] | 'generic';

export function orderProblemOf(code: string): OrderProblem {
  return PROBLEMS.find((known) => known === code) ?? 'generic';
}

/** What the last press of "вище" or "нижче" came to. */
export interface CategoryOrderState {
  readonly problem?: OrderProblem;
  readonly moved?: { readonly name: string; readonly place: number; readonly count: number };
  /** The name of a category that was already first or last. */
  readonly edge?: string;
}
