import type { AdminProduct } from '@shop/contracts';
import { moneyToDecimal } from '@shop/ui';

import { SEARCH_FIELDS, searchFieldsOf } from '../staff/search-texts';
import type { SearchFieldProblem } from '../staff/search-texts';
import { detailFieldsOf } from './product-details-input';

/** The fields of the short form that starts a product. */
export const NEW_PRODUCT_FIELDS = [
  'nameUk',
  'categoryId',
  'measure',
  'sku',
  'price',
  'slug',
  'template',
] as const;

export const PRODUCT_FIELDS = [
  'nameUk',
  'nameEn',
  'descriptionUk',
  'descriptionEn',
  'categoryId',
  'status',
  'slug',
  'composition',
  'widthCm',
  'densityGsm',
  'pattern',
  'careUk',
  'careEn',
  'extra',
  'samplePrice',
  ...SEARCH_FIELDS,
] as const;

export type NewProductField = (typeof NEW_PRODUCT_FIELDS)[number];
export type ProductField = (typeof PRODUCT_FIELDS)[number];

/** Why a field was refused: message keys under `ProductForm.errors`. */
export type FieldProblem =
  | 'name_required'
  | 'name_invalid'
  | 'description_uk_required'
  | 'description_invalid'
  | 'category_required'
  | 'unknown_category'
  | 'measure_required'
  | 'sku_required'
  | 'sku_format'
  | 'sku_taken'
  | 'price_format'
  | 'price_step'
  | 'slug_format'
  | 'slug_required'
  | 'slug_taken'
  | 'status_required'
  | 'percent_format'
  | 'composition_total'
  | 'width_range'
  | 'density_range'
  | 'pattern_unknown'
  | 'care_uk_required'
  | 'care_invalid'
  | 'extra_invalid'
  | 'sample_price'
  | SearchFieldProblem;

/** The API's other refusals staff can do something about; any other is `generic`. */
const PROBLEMS = [
  'stale_version',
  'image_missing',
  'not_found',
  'forbidden',
  'unavailable',
] as const;

export type ProductProblem = (typeof PROBLEMS)[number] | 'generic';

export function productProblemOf(code: string): ProductProblem {
  return PROBLEMS.find((known) => known === code) ?? 'generic';
}

/** What customers would miss in a product on sale. */
export type Missing = 'photo' | 'stock';

/** What a product lacks to be sold well: it can go on sale anyway, after a question (#455). */
export function missingForSale({ images, variants }: AdminProduct): Missing[] {
  const missing: Missing[] = [];
  if (images.length === 0) missing.push('photo');
  if (!variants.some(({ stock, minQuantity }) => stock.available >= minQuantity)) {
    missing.push('stock');
  }
  return missing;
}

/** What the last try to save came to. */
export interface FormState<Field extends string> {
  readonly saved?: boolean;
  readonly problem?: ProductProblem;
  readonly errors?: Readonly<Partial<Record<Field, FieldProblem>>>;
  /** Asked before the product goes on sale without these. */
  readonly missing?: readonly Missing[];
  /** What was typed, to refill the form after a refusal. */
  readonly typed?: Readonly<Record<Field, string>>;
}

export type NewProductState = FormState<NewProductField>;
export type ProductFormState = FormState<ProductField>;

export interface ProductDeleteState {
  readonly problem?: ProductProblem;
}

/** A saved product as the form's fields hold it. */
export function fieldsOf(product: AdminProduct): Record<ProductField, string> {
  return {
    nameUk: product.name.uk,
    nameEn: product.name.en ?? '',
    descriptionUk: product.description?.uk ?? '',
    descriptionEn: product.description?.en ?? '',
    categoryId: product.categoryId,
    status: product.status,
    slug: product.slug,
    ...searchFieldsOf(product),
    ...detailFieldsOf(product),
    samplePrice:
      product.samplePrice === null ? '' : moneyToDecimal(product.samplePrice).replace('.', ','),
  };
}
