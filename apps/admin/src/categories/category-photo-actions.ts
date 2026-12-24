'use server';

import {
  adminCategorySchema,
  imageUploadRequestSchema,
  imageUploadSchema,
  setCategoryImageRequestSchema,
  uuidInputSchema,
  versionSchema,
} from '@shop/contracts';
import type { ImageUpload } from '@shop/contracts';
import type { ApiError } from '@shop/next-session/api-error';
import { load } from '@shop/next-session/api-result';
import { refresh } from 'next/cache';

import { getApiClient } from '../api-client';
import { photoProblemOf } from './category-photo-state';
import type { PhotoProblem } from './category-photo-state';

/** Server actions can be called with anything, so each checks its arguments. */

/** Step 1 (ADR 0015): a form the browser sends the file with. */
export async function startPhotoUpload(
  categoryId: string,
  contentType: string,
): Promise<{ upload: ImageUpload } | { problem: PhotoProblem }> {
  const id = uuidInputSchema.safeParse(categoryId);
  const body = imageUploadRequestSchema.safeParse({ contentType });
  if (!id.success || !body.success) return { problem: 'generic' };
  const client = await getApiClient();
  const form = await load(imageUploadSchema, () =>
    client.POST('/admin/categories/{id}/image/uploads', {
      params: { path: { id: id.data } },
      body: body.data,
    }),
  );
  return form.ok ? { upload: form.data } : { problem: problemOf(form.error) };
}

/** Step 2: the file that was sent becomes the category's photo. `null` when it did. */
export async function setPhoto(
  categoryId: string,
  version: number,
  key: string,
): Promise<PhotoProblem | null> {
  const id = uuidInputSchema.safeParse(categoryId);
  const body = setCategoryImageRequestSchema.safeParse({ version, key });
  if (!id.success || !body.success) return 'generic';
  const client = await getApiClient();
  const saved = await load(adminCategorySchema, () =>
    client.PUT('/admin/categories/{id}/image', {
      params: { path: { id: id.data } },
      body: body.data,
    }),
  );
  refresh();
  return saved.ok ? null : problemOf(saved.error);
}

/** Customers then see the newest product's photo. `null` when it is gone. */
export async function removePhoto(
  categoryId: string,
  shownVersion: number,
): Promise<PhotoProblem | null> {
  const id = uuidInputSchema.safeParse(categoryId);
  const version = versionSchema.safeParse(shownVersion);
  if (!id.success || !version.success) return 'generic';
  const client = await getApiClient();
  const removed = await load(adminCategorySchema, () =>
    client.DELETE('/admin/categories/{id}/image', {
      params: { path: { id: id.data }, query: { version: version.data } },
    }),
  );
  refresh();
  return removed.ok ? null : problemOf(removed.error);
}

/** A refused file is a 400 at `/key`, whose own code says more than the request's. */
function problemOf({ code, fieldErrors }: ApiError): PhotoProblem {
  return photoProblemOf(fieldErrors?.[0]?.code ?? code);
}
