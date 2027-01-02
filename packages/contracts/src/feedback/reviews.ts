import { z } from 'zod';

import { slugSchema, localeSchema } from '../common/localized-text.js';
import { lineTextSchema, longTextSchema } from '../common/text.js';
import { emailSchema } from '../users/users.js';

export const MAX_REVIEW_LENGTH = 3_000;
export const MAX_REVIEW_PHOTOS = 2;
export const MAX_REVIEW_AUTHOR_LENGTH = 60;

/** Field errors of `POST /store/products/{slug}/reviews` a form can explain. */
export const REVIEW_EMAIL_REQUIRED = 'email_required';
export const INVALID_REVIEW_TOKEN = 'invalid_review_token';
export const REVIEW_PHOTO_UNKNOWN = 'photo_unknown';

export const ratingSchema = z.int().min(1).max(5);

/** What `POST /store/review-photos` answers; the review names its photos by these keys. */
export const reviewPhotoKeySchema = z
  .string()
  .regex(/^reviews\/uploads\/[0-9a-f-]{36}\.(jpg|png|webp)$/);

/** The sealed order in the link of the order page and of the email: proves the purchase. */
export const reviewTokenSchema = z.string().trim().min(16).max(1_000);

/** A photo as it is sent: the file itself, not JSON. */
export const photoFileSchema = z
  .instanceof(Uint8Array)
  .meta({ override: { type: 'string', format: 'binary' } });

export const uploadedReviewPhotoSchema = z
  .object({ key: reviewPhotoKeySchema })
  .meta({ id: 'UploadedReviewPhoto' });

export type UploadedReviewPhoto = z.infer<typeof uploadedReviewPhotoSchema>;

/** A customer's review of a product (#822, ADR 0059). */
export const reviewRequestSchema = z
  .strictObject({
    rating: ratingSchema,
    text: longTextSchema(MAX_REVIEW_LENGTH),
    /** Shown beside the review. */
    name: lineTextSchema(MAX_REVIEW_AUTHOR_LENGTH),
    /**
     * Visitors without an account or a token only; never shown. It proves nothing, so it never
     * brings the badge, and the answer does not say whether the shop knows it.
     */
    email: emailSchema.optional(),
    token: reviewTokenSchema.optional(),
    photos: z
      .array(reviewPhotoKeySchema)
      .max(MAX_REVIEW_PHOTOS)
      .refine((keys) => new Set(keys).size === keys.length, 'Each photo once')
      .default([]),
    /** The language of the page, which the text is marked as. */
    locale: localeSchema,
  })
  .meta({ id: 'ReviewRequest' });

export type ReviewRequest = z.infer<typeof reviewRequestSchema>;

/** What of an order can be reviewed. Empty, without a token, until the parcel was handed over. */
export const orderReviewsSchema = z
  .object({
    token: reviewTokenSchema.nullable(),
    /** Still on sale and not reviewed by this customer yet; samples are not products. */
    products: z.array(z.object({ slug: slugSchema, name: z.string() })),
  })
  .meta({ id: 'OrderReviews' });

export type OrderReviews = z.infer<typeof orderReviewsSchema>;
