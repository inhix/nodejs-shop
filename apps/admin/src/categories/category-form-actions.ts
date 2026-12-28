'use server';

import {
  adminCategoryListSchema,
  adminCategorySchema,
  createCategoryRequestSchema,
  uuidInputSchema,
  versionSchema,
} from '@shop/contracts';
import type { AdminCategory, CreateCategoryRequest } from '@shop/contracts';
import type { ApiError } from '@shop/next-session/api-error';
import { load } from '@shop/next-session/api-result';
import type { Loaded } from '@shop/next-session/api-result';
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { getApiClient } from '../api-client';
import { refusalFrom } from '../orders/api-refusal';
import { typedIn } from '../products/form-input';
import { fieldIn, textFrom, TRANSLATIONS, typedAnywhere } from '../staff/languages';
import { searchFieldAt, searchInput } from '../staff/search-texts';
import { CATEGORY_FIELDS, categoryProblemOf } from './category-form-state';
import type {
  CategoryDeleteState,
  CategoryField,
  CategoryFormState,
  FieldProblem,
  TypedCategory,
} from './category-form-state';

/** The category being changed and the version the page showed. */
const targetSchema = z.object({
  id: uuidInputSchema,
  version: z.coerce.number().pipe(versionSchema),
});

type ApiClient = Awaited<ReturnType<typeof getApiClient>>;

/** Creates a category, or saves the one named by `id` (#443). */
export async function saveCategory(
  _previous: CategoryFormState,
  form: FormData,
): Promise<CategoryFormState> {
  const typed: TypedCategory = typedIn(form, CATEGORY_FIELDS);
  const request = createCategoryRequestSchema.safeParse({
    name: textFrom(typed, 'name'),
    description: typedAnywhere(typed, 'description') ? textFrom(typed, 'description') : null,
    ...searchInput(typed),
    parentId: typed.parentId === '' ? null : typed.parentId,
    ...(typed.slug !== '' && { slug: typed.slug }),
  });
  if (!request.success) return { errors: errorsOf(request.error.issues, typed), typed };

  const client = await getApiClient();
  if (!form.has('id')) {
    const created = await create(client, request.data);
    if (created.ok) redirect('/categories?done=created');
    return { ...refused(created.error), typed };
  }
  const target = targetSchema.safeParse({ id: form.get('id'), version: form.get('version') });
  if (!target.success) return { problem: 'generic', typed };
  // An emptied address would silently stay as it was: say so instead.
  if (typed.slug === '') return { errors: { slug: 'slug_required' }, typed };
  const saved = await update(client, target.data, request.data);
  refresh();
  return saved.ok ? { saved: true } : { ...refused(saved.error), typed };
}

/** Deletes an empty category, then goes back to the tree. */
export async function deleteCategory(
  _previous: CategoryDeleteState,
  form: FormData,
): Promise<CategoryDeleteState> {
  const target = targetSchema.safeParse({ id: form.get('id'), version: form.get('version') });
  if (!target.success) return { problem: 'generic' };
  const { id, version } = target.data;
  const client = await getApiClient();
  const refusal = await refusalFrom(() =>
    client.DELETE('/admin/categories/{id}', { params: { path: { id }, query: { version } } }),
  );
  if (refusal === null) redirect('/categories?done=deleted');
  refresh();
  return { problem: categoryProblemOf(refusal) };
}

async function create(
  client: ApiClient,
  request: CreateCategoryRequest,
): Promise<Loaded<AdminCategory>> {
  const list = await load(adminCategoryListSchema, () => client.GET('/admin/categories'));
  if (!list.ok) return list;
  const sortOrder = lastPlace(list.data.items, request.parentId);
  return load(adminCategorySchema, () =>
    client.POST('/admin/categories', { body: { ...request, sortOrder } }),
  );
}

async function update(
  client: ApiClient,
  { id, version }: z.infer<typeof targetSchema>,
  { name, description, seoTitle, seoDescription, slug, parentId }: CreateCategoryRequest,
): Promise<Loaded<AdminCategory>> {
  const list = await load(adminCategoryListSchema, () => client.GET('/admin/categories'));
  if (!list.ok) return list;
  const { items } = list.data;
  const moved = items.some((item) => item.id === id && item.parentId !== parentId);
  return load(adminCategorySchema, () =>
    client.PATCH('/admin/categories/{id}', {
      params: { path: { id } },
      body: {
        version,
        name,
        description,
        seoTitle,
        seoDescription,
        slug,
        parentId,
        ...(moved && { sortOrder: lastPlace(items, parentId) }),
      },
    }),
  );
}

/** A new or moved category goes after its siblings, not among the first ones. */
function lastPlace(items: readonly AdminCategory[], parentId: string | null): number {
  const taken = items.filter((item) => item.parentId === parentId).map((item) => item.sortOrder);
  return Math.max(-1, ...taken) + 1;
}

const REFUSED_FIELDS: Readonly<Partial<Record<string, [CategoryField, FieldProblem]>>> = {
  slug_taken: ['slug', 'slug_taken'],
  slug_required: ['slug', 'slug_required'],
  category_cycle: ['parentId', 'category_cycle'],
  category_too_deep: ['parentId', 'category_too_deep'],
  unknown_category: ['parentId', 'unknown_category'],
};

/** The API's refusal, at its field when it is about one. */
function refused({ code, fieldErrors }: ApiError): CategoryFormState {
  for (const reason of [code, ...(fieldErrors ?? []).map((error) => error.code)]) {
    const field = REFUSED_FIELDS[reason];
    if (field !== undefined) return { errors: { [field[0]]: field[1] } };
  }
  return { problem: categoryProblemOf(fieldErrors?.[0]?.code ?? code) };
}

function errorsOf(issues: readonly z.core.$ZodIssue[], typed: TypedCategory) {
  const errors: Partial<Record<CategoryField, FieldProblem>> = {};
  for (const { path } of issues) {
    const translation = TRANSLATIONS.find((language) => path[1] === language);
    const search = searchFieldAt(path.join('.'), typed);
    if (search !== undefined) errors[search[0]] = search[1];
    else if (path[0] === 'slug') errors.slug = 'slug_format';
    else if (path[0] === 'parentId') errors.parentId = 'unknown_category';
    else if (path[0] === 'description') {
      if (translation !== undefined) {
        errors[fieldIn(translation, 'description')] = 'description_invalid';
      } else {
        errors.descriptionUk =
          typed.descriptionUk === '' ? 'description_uk_required' : 'description_invalid';
      }
    } else if (translation !== undefined) errors[fieldIn(translation, 'name')] = 'name_too_long';
    else errors.nameUk = typed.nameUk === '' ? 'name_required' : 'name_too_long';
  }
  return errors;
}
