'use server';

import {
  DEFAULT_LOCALE,
  LOCALES,
  addImageRequestSchema,
  adminProductImageListSchema,
  adminProductImageSchema,
  adminProductSchema,
  imageUploadRequestSchema,
  imageUploadSchema,
  updateImageRequestSchema,
  uuidInputSchema,
} from '@shop/contracts';
import type { ImageUpload } from '@shop/contracts';
import type { ApiError } from '@shop/next-session/api-error';
import { load } from '@shop/next-session/api-result';
import { refresh } from 'next/cache';

import { getApiClient } from '../api-client';
import { refusalFrom } from '../orders/api-refusal';
import { fieldIn, lacksUkrainian, textFrom } from '../staff/languages';
import { droppedIds, movedIds, pressedSchema } from '../staff/list-order';
import { errorsOf, targetSchema, typedIn } from './form-input';
import { PHOTO_FIELDS, photoProblemOf } from './photo-state';
import type {
  PhotoDeleteState,
  PhotoFormState,
  PhotoOrderState,
  PhotoProblem,
} from './photo-state';

/** Server actions can be called with anything, so each checks its arguments. */

/** Step 1 (ADR 0015): a form the browser sends the file with. */
export async function startPhotoUpload(
  productId: string,
  contentType: string,
): Promise<{ upload: ImageUpload } | { problem: PhotoProblem }> {
  const id = uuidInputSchema.safeParse(productId);
  const body = imageUploadRequestSchema.safeParse({ contentType });
  if (!id.success || !body.success) return { problem: 'generic' };
  const client = await getApiClient();
  const form = await load(imageUploadSchema, () =>
    client.POST('/admin/products/{id}/images/uploads', {
      params: { path: { id: id.data } },
      body: body.data,
    }),
  );
  return form.ok ? { upload: form.data } : { problem: problemOf(form.error) };
}

/** Step 2: the file that was sent becomes the product's last photo. `null` when it did. */
export async function addPhoto(productId: string, key: string): Promise<PhotoProblem | null> {
  const id = uuidInputSchema.safeParse(productId);
  const body = addImageRequestSchema.safeParse({ key });
  if (!id.success || !body.success) return 'generic';
  const client = await getApiClient();
  const added = await load(adminProductImageSchema, () =>
    client.POST('/admin/products/{id}/images', {
      params: { path: { id: id.data } },
      body: body.data,
    }),
  );
  refresh();
  return added.ok ? null : problemOf(added.error);
}

/**
 * Moves a photo one place, or to where it was dropped. The new order is worked out from the photos
 * as they are now, not as the page showed them, so a move never undoes a colleague's change.
 */
export async function movePhoto(
  _previous: PhotoOrderState,
  form: FormData,
): Promise<PhotoOrderState> {
  const productId = uuidInputSchema.safeParse(form.get('productId'));
  const pressed = pressedSchema.safeParse(form.get('move'));
  if (!productId.success || !pressed.success) return { problem: 'generic' };
  const params = { path: { id: productId.data } };
  const [move, id, beforeId = null] = pressed.data;

  const client = await getApiClient();
  const now = await load(adminProductSchema, () => client.GET('/admin/products/{id}', { params }));
  if (!now.ok) return { problem: problemOf(now.error) };
  const current = now.data.images.map((image) => image.id);
  const dropped = move === 'last' || move === 'before';
  const ids = dropped ? droppedIds(current, { id, beforeId }) : movedIds(current, id, move);
  if (!current.includes(id) || ids === null) {
    refresh();
    return dropped || !current.includes(id) ? { problem: 'images_changed' } : { edge: true };
  }
  const saved = await load(adminProductImageListSchema, () =>
    client.PUT('/admin/products/{id}/images/order', { params, body: { ids } }),
  );
  refresh();
  if (!saved.ok) return { problem: problemOf(saved.error) };
  return { moved: { place: ids.indexOf(id) + 1, count: ids.length } };
}

/** Saves what a photo shows, in words, and the variant it is of. */
export async function savePhoto(
  _previous: PhotoFormState,
  form: FormData,
): Promise<PhotoFormState> {
  const typed = typedIn(form, PHOTO_FIELDS);
  const target = targetSchema.safeParse({ id: form.get('id'), version: form.get('version') });
  if (!target.success) return { problem: 'generic', typed };
  if (lacksUkrainian(typed, 'alt')) {
    return { errors: { altUk: 'alt_uk_required' }, typed };
  }
  const { id, version } = target.data;
  const body = updateImageRequestSchema.safeParse({
    version,
    alt: typed.altUk === '' ? null : textFrom(typed, 'alt'),
    variantId: typed.variantId === '' ? null : typed.variantId,
  });
  if (!body.success) {
    const errors = errorsOf(
      body.error.issues,
      (path) =>
        [
          fieldIn(LOCALES.find((language) => path === `alt.${language}`) ?? DEFAULT_LOCALE, 'alt'),
          'alt_invalid',
        ] as const,
    );
    return { errors, typed };
  }
  const client = await getApiClient();
  const saved = await load(adminProductImageSchema, () =>
    client.PATCH('/admin/product-images/{id}', { params: { path: { id } }, body: body.data }),
  );
  refresh();
  return saved.ok ? { saved: true } : { problem: problemOf(saved.error), typed };
}

export async function deletePhoto(
  _previous: PhotoDeleteState,
  form: FormData,
): Promise<PhotoDeleteState> {
  const target = targetSchema.safeParse({ id: form.get('id'), version: form.get('version') });
  if (!target.success) return { problem: 'generic' };
  const { id, version } = target.data;
  const client = await getApiClient();
  const refusal = await refusalFrom(() =>
    client.DELETE('/admin/product-images/{id}', { params: { path: { id }, query: { version } } }),
  );
  refresh();
  return refusal === null ? {} : { problem: photoProblemOf(refusal) };
}

/** A refused field's own code says more than the request's. */
function problemOf({ code, fieldErrors }: ApiError): PhotoProblem {
  return photoProblemOf(fieldErrors?.[0]?.code ?? code);
}
