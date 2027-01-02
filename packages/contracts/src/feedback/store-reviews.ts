import { z } from 'zod';

import { localeSchema } from '../common/localized-text.js';
import { paginatedSchema, paginationQuerySchema } from '../common/pagination.js';
import { httpUrlSchema } from '../common/text.js';
import { ratingSchema } from './reviews.js';

/** The stars of a product, from the reviews customers see. */
export const ratingSummarySchema = z
  .object({
    count: z.int().min(1),
    /** Rounded to one decimal. */
    average: z.number().min(1).max(5),
  })
  .meta({ id: 'RatingSummary' });

export type RatingSummary = z.infer<typeof ratingSummarySchema>;

export const storeReviewSchema = z
  .object({
    id: z.uuid(),
    /** `null` once the writer's account was deleted. */
    author: z.string().nullable(),
    /** "Покупку підтверджено" (ADR 0059). */
    verified: z.boolean(),
    rating: ratingSchema,
    text: z.string(),
    /** The language of the page it was written on; the text itself is never translated. */
    locale: localeSchema,
    photos: z.array(z.object({ url: httpUrlSchema, smallUrl: httpUrlSchema })),
    /** The shop's answer under the review. */
    reply: z.string().nullable(),
    createdAt: z.iso.datetime(),
  })
  .meta({ id: 'StoreReview' });

export type StoreReview = z.infer<typeof storeReviewSchema>;

/** A page of a product's reviews, the newest first. */
export const storeReviewListSchema = paginatedSchema(storeReviewSchema)
  .extend({
    /** `null` without reviews. */
    summary: ratingSummarySchema
      .extend({
        /** How many reviews have one star, two stars, ... five. */
        stars: z.array(z.int().min(0)).length(5),
      })
      .nullable(),
    /** Whether the form can offer photos in this shop (ADR 0060). */
    photosAccepted: z.boolean(),
  })
  .meta({ id: 'StoreReviewList' });

export type StoreReviewList = z.infer<typeof storeReviewListSchema>;

export const storeReviewListQuerySchema = paginationQuerySchema;
export type StoreReviewListQuery = z.infer<typeof storeReviewListQuerySchema>;
