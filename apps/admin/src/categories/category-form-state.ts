export const CATEGORY_FIELDS = ['nameUk', 'nameEn', 'parentId', 'slug'] as const;
export type CategoryField = (typeof CATEGORY_FIELDS)[number];
export type TypedCategory = Readonly<Record<CategoryField, string>>;

/** Why a field was refused: message keys under `CategoryForm.errors`. */
export type FieldProblem =
  | 'name_required'
  | 'name_too_long'
  | 'slug_format'
  | 'slug_required'
  | 'slug_taken'
  | 'category_cycle'
  | 'category_too_deep'
  | 'unknown_category';

/** The API's other refusals staff can do something about; any other is `generic`. */
const PROBLEMS = [
  'stale_version',
  'category_not_empty',
  'not_found',
  'forbidden',
  'unavailable',
] as const;

export type CategoryProblem = (typeof PROBLEMS)[number] | 'generic';

export function categoryProblemOf(code: string): CategoryProblem {
  return PROBLEMS.find((known) => known === code) ?? 'generic';
}

/** What the last try to save came to. */
export interface CategoryFormState {
  readonly saved?: boolean;
  readonly problem?: CategoryProblem;
  readonly errors?: Readonly<Partial<Record<CategoryField, FieldProblem>>>;
  /** What was typed, to refill the form after a refusal. */
  readonly typed?: TypedCategory;
}

export interface CategoryDeleteState {
  readonly problem?: CategoryProblem;
}
