import type { AdminCategory } from '@shop/contracts';

import { SEARCH_FIELDS, searchFieldsOf } from '../staff/search-texts';
import type { SearchFieldProblem } from '../staff/search-texts';

/** Set on a saved category's page only (#630): a new one starts with its name and place. */
export const CATEGORY_TEXT_FIELDS = ['descriptionUk', 'descriptionEn', ...SEARCH_FIELDS] as const;

export const CATEGORY_FIELDS = [
  'nameUk',
  'nameEn',
  'parentId',
  'slug',
  ...CATEGORY_TEXT_FIELDS,
] as const;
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
  | 'unknown_category'
  | 'description_uk_required'
  | 'description_invalid'
  | SearchFieldProblem;

/** The API's other refusals staff can do something about; any other is `generic`. */
const PROBLEMS = [
  'stale_version',
  'image_missing',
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

/** A saved category as the form's fields hold it. */
export function fieldsOf(category: AdminCategory): TypedCategory {
  return {
    nameUk: category.name.uk,
    nameEn: category.name.en ?? '',
    parentId: category.parentId ?? '',
    slug: category.slug,
    descriptionUk: category.description?.uk ?? '',
    descriptionEn: category.description?.en ?? '',
    ...searchFieldsOf(category),
  };
}
