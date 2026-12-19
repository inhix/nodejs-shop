import { z } from 'zod';

import { localizedTextInputSchema, localizedTextSchema } from '../common/localized-text.js';
import { httpUrlSchema } from '../common/text.js';
import { versionSchema } from './admin-categories.js';
import { uuidInputSchema } from '../common/ids.js';

/**
 * Product images (#84). Staff upload a file straight to storage with a presigned form, then
 * confirm it, which adds it to the product (ADR 0015).
 */

/** The image types a product may have. Browsers show all three. */
export const IMAGE_CONTENT_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

export const imageContentTypeSchema = z.enum(IMAGE_CONTENT_TYPES).meta({ id: 'ImageContentType' });

export type ImageContentType = z.infer<typeof imageContentTypeSchema>;

/** 10 MiB: enough for a sharp product photo, small enough to keep the bucket cheap. */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/**
 * An object's key, chosen by the server under the product it belongs to: an upload's (from
 * `createImageUpload`), or, once added, the image's own copy of it (ADR 0015).
 */
export const imageKeySchema = z
  .string()
  .regex(
    /^products\/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(jpg|png|webp)$/,
  )
  .meta({
    id: 'ImageKey',
    description:
      "Chosen by the server: an upload's `key` from `createImageUpload`, or an added image's own copy.",
  });

/** `POST /admin/products/{id}/images/uploads`: the type of the file about to be sent. */
export const imageUploadRequestSchema = z
  .strictObject({ contentType: imageContentTypeSchema })
  .meta({ id: 'ImageUploadRequest' });

export type ImageUploadRequest = z.infer<typeof imageUploadRequestSchema>;

/**
 * A form to send the file with: `POST url` as `multipart/form-data`, every field of `fields`
 * first, then the file as the last field, named `file`. Storage refuses a file of another type,
 * one larger than `maxBytes`, or a form used after `expiresAt`.
 */
export const imageUploadSchema = z
  .object({
    key: imageKeySchema,
    url: httpUrlSchema,
    fields: z.record(z.string(), z.string()),
    maxBytes: z.int().min(1),
    expiresAt: z.iso.datetime(),
  })
  .meta({ id: 'ImageUpload' });

export type ImageUpload = z.infer<typeof imageUploadSchema>;

/** `POST /admin/products/{id}/images`: confirms an uploaded file and adds it, last. */
export const addImageRequestSchema = z
  .strictObject({
    key: imageKeySchema,
    alt: localizedTextInputSchema.nullable().default(null),
    /** Set when the image shows one variant (for example one colour). */
    variantId: uuidInputSchema.nullable().default(null),
  })
  .meta({ id: 'AddImageRequest' });

export type AddImageRequest = z.infer<typeof addImageRequestSchema>;

/** Only the fields to change, plus the version they are based on. */
export const updateImageRequestSchema = z
  .strictObject({
    version: versionSchema,
    alt: localizedTextInputSchema.nullable().optional(),
    variantId: uuidInputSchema.nullable().optional(),
    /** Lower comes first; ties keep upload order. The first image is the product's card. */
    sortOrder: z.int().min(0).max(10_000).optional(),
  })
  .meta({ id: 'UpdateImageRequest' });

export type UpdateImageRequest = z.infer<typeof updateImageRequestSchema>;

export const adminProductImageSchema = z
  .object({
    id: z.uuid(),
    productId: z.uuid(),
    variantId: z.uuid().nullable(),
    key: imageKeySchema,
    url: httpUrlSchema,
    alt: localizedTextSchema.nullable(),
    sortOrder: z.int().min(0),
    version: versionSchema,
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'AdminProductImage' });

export type AdminProductImage = z.infer<typeof adminProductImageSchema>;
