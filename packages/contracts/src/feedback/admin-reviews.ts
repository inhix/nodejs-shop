import { z } from 'zod';

import { uuidInputSchema } from '../common/ids.js';
import { localeSchema, slugSchema } from '../common/localized-text.js';
import { paginatedSchema, paginationQuerySchema } from '../common/pagination.js';
import { longTextSchema } from '../common/text.js';
import { versionSchema } from '../catalog/admin-categories.js';
import { MAX_REVIEW_PHOTOS, ratingSchema } from './reviews.js';

export const REVIEW_STATUSES = ['pending', 'approved', 'refused'] as const;
export const reviewStatusSchema = z.enum(REVIEW_STATUSES).meta({ id: 'ReviewStatus' });
export type ReviewStatus = z.infer<typeof reviewStatusSchema>;

/** Why staff refused a review. Only staff see it. */
export const REVIEW_REFUSAL_REASONS = [
  'spam',
  'offensive',
  'not_about_product',
  'personal_data',
  'other',
] as const;
export const reviewRefusalReasonSchema = z
  .enum(REVIEW_REFUSAL_REASONS)
  .meta({ id: 'ReviewRefusalReason' });
export type ReviewRefusalReason = z.infer<typeof reviewRefusalReasonSchema>;

/** `waiting`: the worker has not drawn it yet. `unreadable`: the file was no photo. */
export const REVIEW_PHOTO_STATES = ['waiting', 'ready', 'unreadable'] as const;
export const reviewPhotoStateSchema = z.enum(REVIEW_PHOTO_STATES);
export type ReviewPhotoState = z.infer<typeof reviewPhotoStateSchema>;

export const MAX_REVIEW_REPLY_LENGTH = 1_000;

/** 409 of approving: a photo is still being drawn. */
export const REVIEW_PHOTOS_NOT_READY = 'photos_not_ready';
/** 409 of answering: customers do not see the review. */
export const REVIEW_NOT_APPROVED = 'not_approved';

/** A review as staff check it. */
export const adminReviewSchema = z
  .object({
    id: z.uuid(),
    product: z.object({
      id: z.uuid(),
      slug: slugSchema,
      /** Ukrainian. */
      name: z.string(),
    }),
    author: z.string().nullable(),
    email: z.string().nullable(),
    verified: z.boolean(),
    /** The order that proves the purchase. */
    order: z.object({ id: z.uuid(), number: z.int() }).nullable(),
    rating: ratingSchema,
    text: z.string(),
    locale: localeSchema,
    status: reviewStatusSchema,
    refusalReason: reviewRefusalReasonSchema.nullable(),
    reply: z.string().nullable(),
    photos: z.array(
      z.object({ id: z.uuid(), state: reviewPhotoStateSchema, published: z.boolean() }),
    ),
    createdAt: z.iso.datetime(),
    version: z.int(),
  })
  .meta({ id: 'AdminReview' });

export type AdminReview = z.infer<typeof adminReviewSchema>;

export const adminReviewListSchema = paginatedSchema(adminReviewSchema).meta({
  id: 'AdminReviewList',
});
export type AdminReviewList = z.infer<typeof adminReviewListSchema>;

export const adminReviewListQuerySchema = paginationQuerySchema.extend({
  status: reviewStatusSchema.default('pending'),
});
export type AdminReviewListQuery = z.infer<typeof adminReviewListQuerySchema>;

export const reviewPhotoQuerySchema = z.strictObject({
  size: z.enum(['large', 'small']).default('large'),
});
export type ReviewPhotoQuery = z.infer<typeof reviewPhotoQuerySchema>;

export const approveReviewSchema = z
  .strictObject({
    version: versionSchema,
    /** The photos customers will see; the others are deleted. */
    photoIds: z.array(uuidInputSchema).max(MAX_REVIEW_PHOTOS),
  })
  .meta({ id: 'ApproveReview' });
export type ApproveReview = z.infer<typeof approveReviewSchema>;

export const refuseReviewSchema = z
  .strictObject({ version: versionSchema, reason: reviewRefusalReasonSchema })
  .meta({ id: 'RefuseReview' });
export type RefuseReview = z.infer<typeof refuseReviewSchema>;

export const replyToReviewSchema = z
  .strictObject({
    version: versionSchema,
    /** `null` takes the answer back. */
    reply: longTextSchema(MAX_REVIEW_REPLY_LENGTH).nullable(),
  })
  .meta({ id: 'ReplyToReview' });
export type ReplyToReview = z.infer<typeof replyToReviewSchema>;
