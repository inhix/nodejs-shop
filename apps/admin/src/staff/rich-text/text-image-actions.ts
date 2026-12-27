'use server';

import {
  addTextImageRequestSchema,
  imageUploadRequestSchema,
  imageUploadSchema,
  textImageSchema,
} from '@shop/contracts';
import type { AddTextImageRequest, ImageUpload } from '@shop/contracts';
import type { ApiError } from '@shop/next-session/api-error';
import { load } from '@shop/next-session/api-result';

import { getApiClient } from '../../api-client';
import { textImageProblemOf } from './text-image-problem';
import type { TextImageProblem } from './text-image-problem';

/**
 * Server actions can be called with anything, so each checks its arguments. Neither refreshes the
 * page: the text the image is for is not saved yet.
 */

/** Step 1 (ADR 0015): a form the browser sends the file with. */
export async function startTextImageUpload(
  contentType: string,
): Promise<{ upload: ImageUpload } | { problem: TextImageProblem }> {
  const body = imageUploadRequestSchema.safeParse({ contentType });
  if (!body.success) return { problem: 'generic' };
  const client = await getApiClient();
  const form = await load(imageUploadSchema, () =>
    client.POST('/admin/text-images/uploads', { body: body.data }),
  );
  return form.ok ? { upload: form.data } : { problem: problemOf(form.error) };
}

/** Step 2: the file that was sent may be shown in a text, under this key. */
export async function addTextImage(
  request: AddTextImageRequest,
): Promise<{ key: string } | { problem: TextImageProblem }> {
  const body = addTextImageRequestSchema.safeParse(request);
  if (!body.success) return { problem: 'generic' };
  const client = await getApiClient();
  const added = await load(textImageSchema, () =>
    client.POST('/admin/text-images', { body: body.data }),
  );
  return added.ok ? { key: added.data.key } : { problem: problemOf(added.error) };
}

/** A refused field's own code says more than the request's. */
function problemOf({ code, fieldErrors }: ApiError): TextImageProblem {
  return textImageProblemOf(fieldErrors?.[0]?.code ?? code);
}
