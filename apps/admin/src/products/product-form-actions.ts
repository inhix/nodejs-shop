'use server';

import {
  adminProductSchema,
  createProductRequestSchema,
  skuSchema,
  updateProductRequestSchema,
  uuidInputSchema,
} from '@shop/contracts';
import type { ApiError } from '@shop/next-session/api-error';
import { load } from '@shop/next-session/api-result';
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';

import { getApiClient } from '../api-client';
import { refusalFrom } from '../orders/api-refusal';
import { kopiykasOf } from '../staff/kopiykas';
import { fieldIn, lacksUkrainian, textFrom, TRANSLATIONS } from '../staff/languages';
import { searchFieldAt, searchInput } from '../staff/search-texts';
import { errorsOf, targetSchema, typedIn } from './form-input';
import { detailsInput, samplePriceInput } from './product-details-input';
import {
  missingForSale,
  NEW_PRODUCT_FIELDS,
  PRODUCT_FIELDS,
  productProblemOf,
} from './product-form-state';
import type {
  FieldProblem,
  FormState,
  NewProductField,
  NewProductState,
  ProductDeleteState,
  ProductField,
  ProductFormState,
} from './product-form-state';

/** Starts a product as a draft with its first variant, then opens its page (#455). */
export async function createProduct(
  _previous: NewProductState,
  form: FormData,
): Promise<NewProductState> {
  const typed = typedIn(form, NEW_PRODUCT_FIELDS);
  const amount = kopiykasOf(typed.price);
  const price = { amount, currency: 'UAH' };
  const byLength = typed.measure === 'length';
  const request = createProductRequestSchema.safeParse({
    categoryId: typed.categoryId,
    name: { uk: typed.nameUk },
    ...(typed.slug !== '' && { slug: typed.slug }),
    variants: [
      {
        measure: typed.measure,
        sku: typed.sku,
        ...(byLength ? { pricePerMetre: price } : { price }),
      },
    ],
  });
  if (!request.success) {
    const errors = errorsOf<NewProductField, FieldProblem>(request.error.issues, (path) => {
      if (path.startsWith('name')) {
        return ['nameUk', typed.nameUk === '' ? 'name_required' : 'name_invalid'];
      }
      if (path === 'categoryId') {
        return ['categoryId', typed.categoryId === '' ? 'category_required' : 'unknown_category'];
      }
      if (path === 'slug') return ['slug', 'slug_format'];
      if (path.endsWith('.sku')) return ['sku', typed.sku === '' ? 'sku_required' : 'sku_format'];
      if (path.endsWith('.measure')) return ['measure', 'measure_required'];
      return ['price', byLength && amount !== null ? 'price_step' : 'price_format'];
    });
    // Without a measure the rest of the variant is not checked, so check it here.
    if (errors.measure !== undefined) {
      if (typed.sku === '') errors.sku = 'sku_required';
      else if (!skuSchema.safeParse(typed.sku).success) errors.sku = 'sku_format';
      if (amount === null) errors.price = 'price_format';
    }
    return { errors, typed };
  }
  const client = await getApiClient();
  const created = await load(adminProductSchema, () =>
    client.POST('/admin/products', { body: request.data }),
  );
  if (!created.ok) return { ...refused(created.error, NEW_PRODUCT_FIELDS), typed };
  // A template has no values, so nothing of it can be saved yet: the product's page puts it in the form.
  const template = uuidInputSchema.safeParse(typed.template);
  redirect(
    `/products/${created.data.id}?done=created${template.success ? `&template=${template.data}` : ''}`,
  );
}

/**
 * Saves a product's texts, category, status, address (#455), fabric details (#456) and
 * how its page looks in search results (#630).
 */
export async function saveProduct(
  _previous: ProductFormState,
  form: FormData,
): Promise<ProductFormState> {
  const typed = typedIn(form, PRODUCT_FIELDS);
  const target = targetSchema.safeParse({ id: form.get('id'), version: form.get('version') });
  if (!target.success) return { problem: 'generic', typed };
  if (lacksUkrainian(typed, 'description')) {
    return { errors: { descriptionUk: 'description_uk_required' }, typed };
  }
  if (lacksUkrainian(typed, 'care')) {
    return { errors: { careUk: 'care_uk_required' }, typed };
  }
  const { id, version } = target.data;
  const request = updateProductRequestSchema.safeParse({
    version,
    categoryId: typed.categoryId,
    name: textFrom(typed, 'name'),
    description: typed.descriptionUk === '' ? null : textFrom(typed, 'description'),
    slug: typed.slug,
    status: typed.status,
    details: detailsInput(typed),
    samplePrice: samplePriceInput(typed.samplePrice),
    ...searchInput(typed),
  });
  if (!request.success) {
    const errors = errorsOf(request.error.issues, (path) => savedFieldAt(path, typed));
    return { errors, typed };
  }
  const client = await getApiClient();
  const params = { path: { id } };
  if (typed.status === 'active' && form.get('confirmed') !== 'yes') {
    const now = await load(adminProductSchema, () =>
      client.GET('/admin/products/{id}', { params }),
    );
    if (!now.ok) return { problem: productProblemOf(now.error.code), typed };
    const missing = now.data.status === 'active' ? [] : missingForSale(now.data);
    if (missing.length > 0) return { missing, typed };
  }
  const saved = await load(adminProductSchema, () =>
    client.PATCH('/admin/products/{id}', { params, body: request.data }),
  );
  refresh();
  return saved.ok ? { saved: true } : { ...refused(saved.error, PRODUCT_FIELDS), typed };
}

/** Deletes a product with its variants, then goes back to the list. */
export async function deleteProduct(
  _previous: ProductDeleteState,
  form: FormData,
): Promise<ProductDeleteState> {
  const target = targetSchema.safeParse({ id: form.get('id'), version: form.get('version') });
  if (!target.success) return { problem: 'generic' };
  const { id, version } = target.data;
  const client = await getApiClient();
  const refusal = await refusalFrom(() =>
    client.DELETE('/admin/products/{id}', { params: { path: { id }, query: { version } } }),
  );
  // No refresh: with the new version the form above would save over a colleague's change.
  if (refusal !== null) return { problem: productProblemOf(refusal) };
  redirect('/products?done=deleted');
}

/** Which field of the product's page an issue is about, and what it says there. */
function savedFieldAt(
  path: string,
  typed: Readonly<Record<ProductField, string>>,
): readonly [ProductField, FieldProblem] {
  for (const language of TRANSLATIONS) {
    if (path === `name.${language}`) return [fieldIn(language, 'name'), 'name_invalid'];
    if (path === `description.${language}`) {
      return [fieldIn(language, 'description'), 'description_invalid'];
    }
    if (path === `details.care.${language}`) return [fieldIn(language, 'care'), 'care_invalid'];
  }
  if (path.startsWith('name')) {
    return ['nameUk', typed.nameUk === '' ? 'name_required' : 'name_invalid'];
  }
  if (path === 'slug') return ['slug', typed.slug === '' ? 'slug_required' : 'slug_format'];
  const search = searchFieldAt(path, typed);
  if (search !== undefined) return search;
  // The whole composition is refused only when its shares do not add up.
  if (path === 'details.composition') return ['composition', 'composition_total'];
  const [, field, problem] =
    SAVED_FIELDS.find(([prefix]) => path.startsWith(prefix)) ??
    (['', 'descriptionUk', 'description_invalid'] as const);
  return [field, problem];
}

const SAVED_FIELDS: readonly (readonly [string, ProductField, FieldProblem])[] = [
  ['categoryId', 'categoryId', 'unknown_category'],
  ['status', 'status', 'status_required'],
  ['details.composition', 'composition', 'percent_format'],
  ['details.widthCm', 'widthCm', 'width_range'],
  ['details.densityGsm', 'densityGsm', 'density_range'],
  ['details.pattern', 'pattern', 'pattern_unknown'],
  ['details.care', 'careUk', 'care_invalid'],
  ['details.extra', 'extra', 'extra_invalid'],
  ['samplePrice', 'samplePrice', 'sample_price'],
];

/** The refusals that are about one field, by the API's code. */
const REFUSED_FIELDS: Readonly<Partial<Record<string, [NewProductField, FieldProblem]>>> = {
  slug_taken: ['slug', 'slug_taken'],
  slug_required: ['slug', 'slug_required'],
  sku_taken: ['sku', 'sku_taken'],
  unknown_category: ['categoryId', 'unknown_category'],
};

/** The API's refusal, at its field when the form has one for it. */
function refused<Field extends string>(
  { code, fieldErrors }: ApiError,
  fields: readonly Field[],
): FormState<Field> {
  for (const reason of [code, ...(fieldErrors ?? []).map((error) => error.code)]) {
    const [name, problem] = REFUSED_FIELDS[reason] ?? [];
    const field = fields.find((known) => known === name);
    if (field !== undefined && problem !== undefined) {
      const errors: Partial<Record<Field, FieldProblem>> = {};
      errors[field] = problem;
      return { errors };
    }
  }
  return { problem: productProblemOf(fieldErrors?.[0]?.code ?? code) };
}
