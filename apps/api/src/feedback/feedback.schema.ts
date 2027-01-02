import { LOCALES } from '@shop/contracts';
import type { Locale } from '@shop/contracts';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { products } from '../catalog/catalog.schema.js';
import { emailCheck, id, oneOf, positive, timestamps, version } from '../database/columns.js';
import { orders } from '../orders/orders.schema.js';
import { users } from '../users/users.schema.js';

export const REVIEW_STATUSES = ['pending', 'approved', 'refused'] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

/** Why staff refused a review; only staff see it. */
export const REFUSAL_REASONS = [
  'spam',
  'offensive',
  'not_about_product',
  'personal_data',
  'other',
] as const;
export type RefusalReason = (typeof REFUSAL_REASONS)[number];

export const REVIEW_PHOTO_STATES = ['waiting', 'ready', 'unreadable'] as const;
export type ReviewPhotoState = (typeof REVIEW_PHOTO_STATES)[number];

/** Reviews of products (ADR 0059). Customers see only approved ones. */
export const productReviews = pgTable(
  'product_reviews',
  {
    id: id(),
    productId: uuid()
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    /** Who wrote it, if they were signed in. */
    userId: uuid().references(() => users.id, { onDelete: 'restrict' }),
    /** The order that proves the purchase. */
    orderId: uuid().references(() => orders.id, { onDelete: 'restrict' }),
    /** Null once the account was deleted, like the name. */
    email: text(),
    authorName: text(),
    /**
     * One person, for "one review per product per person" (`authorKeyOf`). A typed address has
     * keys of its own, so nobody can touch the review of somebody whose email they know.
     */
    authorKey: text().notNull(),
    rating: smallint().notNull(),
    text: text().notNull(),
    locale: text().$type<Locale>().notNull(),
    /** "Покупку підтверджено": the purchase was proven when the review was sent. */
    verified: boolean().notNull(),
    status: text().$type<ReviewStatus>().notNull().default('pending'),
    refusalReason: text().$type<RefusalReason>(),
    reply: text(),
    repliedAt: timestamp({ withTimezone: true }),
    moderatedBy: uuid().references(() => users.id, { onDelete: 'restrict' }),
    moderatedAt: timestamp({ withTimezone: true }),
    version: version(),
    ...timestamps(),
  },
  (table) => [
    check('product_reviews_rating_valid', sql`${table.rating} BETWEEN 1 AND 5`),
    emailCheck('product_reviews_email_normalized', table.email),
    oneOf('product_reviews_locale_valid', table.locale, LOCALES),
    oneOf('product_reviews_status_valid', table.status, REVIEW_STATUSES),
    oneOf('product_reviews_refusal_reason_valid', table.refusalReason, REFUSAL_REASONS),
    check(
      'product_reviews_refusal_has_reason',
      sql`(${table.status} = 'refused') = (${table.refusalReason} IS NOT NULL)`,
    ),
    check(
      'product_reviews_reply_has_time',
      sql`(${table.reply} IS NULL) = (${table.repliedAt} IS NULL)`,
    ),
    check('product_reviews_verified_has_order', sql`${table.orderId} IS NULL OR ${table.verified}`),
    positive('product_reviews_version_positive', table.version),
    uniqueIndex('product_reviews_one_pending')
      .on(table.productId, table.authorKey)
      .where(sql`${table.status} = 'pending'`),
    uniqueIndex('product_reviews_one_approved')
      .on(table.productId, table.authorKey)
      .where(sql`${table.status} = 'approved'`),
    index('product_reviews_product_idx').on(table.productId, table.status, table.id),
    index('product_reviews_status_idx').on(table.status, table.id),
    index('product_reviews_user_idx').on(table.userId),
    index('product_reviews_order_idx').on(table.orderId),
    index('product_reviews_moderated_by_idx').on(table.moderatedBy),
    index('product_reviews_email_idx').on(table.email),
  ],
);

/** Photos of reviews; the files are in `PrivatePhotos` (ADR 0060). */
export const reviewPhotos = pgTable(
  'review_photos',
  {
    id: id(),
    reviewId: uuid()
      .notNull()
      .references(() => productReviews.id, { onDelete: 'cascade' }),
    /** As it was sent. Kept after the worker deleted the file, so it is used only once. */
    uploadKey: text().notNull().unique('review_photos_upload_key_unique'),
    state: text().$type<ReviewPhotoState>().notNull().default('waiting'),
    /** The redrawn photo, once `ready`. */
    key: text().unique('review_photos_key_unique'),
    /** Staff allowed it, so it is in the public bucket too. */
    published: boolean().notNull().default(false),
    sortOrder: smallint().notNull(),
    ...timestamps(),
  },
  (table) => [
    oneOf('review_photos_state_valid', table.state, REVIEW_PHOTO_STATES),
    check(
      'review_photos_ready_has_key',
      sql`(${table.state} = 'ready') = (${table.key} IS NOT NULL)`,
    ),
    check(
      'review_photos_published_is_ready',
      sql`NOT ${table.published} OR ${table.state} = 'ready'`,
    ),
    index('review_photos_review_idx').on(table.reviewId, table.sortOrder),
  ],
);
