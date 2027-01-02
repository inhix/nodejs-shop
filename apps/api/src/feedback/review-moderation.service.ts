import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { REVIEW_NOT_APPROVED, REVIEW_PHOTOS_NOT_READY } from '@shop/contracts';
import type {
  AdminReview,
  AdminReviewList,
  AdminReviewListQuery,
  ApproveReview,
  RefuseReview,
  ReplyToReview,
} from '@shop/contracts';
import { and, asc, count, desc, eq, gt, inArray, lt, ne, sum } from 'drizzle-orm';
import { z } from 'zod';

import { CatalogService } from '../catalog/catalog.service.js';
import { ProductRatings } from '../catalog/product-ratings.service.js';
import { DRIZZLE } from '../database/database.module.js';
import type { Database, DbExecutor, Transaction } from '../database/drizzle.js';
import { decodeCursor, encodeCursor } from '../http/cursor.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { ValidationProblemException } from '../http/validation.js';
import { OrdersService } from '../orders/orders.service.js';
import { AuditService } from '../platform/audit/audit.service.js';
import type { AuditContext } from '../platform/audit/audit.service.js';
import { PrivatePhotos } from '../platform/storage/private-photos.js';
import { productReviews, reviewPhotos } from './feedback.schema.js';
import { filesOf, ReviewPhotoFiles } from './review-photo-files.js';
import { deleteReviews } from './reviews.service.js';

type Review = typeof productReviews.$inferSelect;
type Photo = typeof reviewPhotos.$inferSelect;

/** Who of the staff acts, in which request. */
export interface Moderator extends AuditContext {
  readonly actorId: string;
}

const cursorSchema = z.strictObject({ id: z.uuid() });

function notFound(what: string): ProblemException {
  return new ProblemException(HttpStatus.NOT_FOUND, { detail: `No such ${what}.` });
}

function conflict(code: string, detail: string, extensions?: Record<string, unknown>) {
  return new ProblemException(HttpStatus.CONFLICT, { code, detail, extensions });
}

/** Staff check reviews: nothing is shown before they allow it (#822, ADR 0059). */
@Injectable()
export class ReviewModeration {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(CatalogService) private readonly catalog: CatalogService,
    @Inject(ProductRatings) private readonly ratings: ProductRatings,
    @Inject(OrdersService) private readonly orders: OrdersService,
    @Inject(PrivatePhotos) private readonly photos: PrivatePhotos,
    @Inject(ReviewPhotoFiles) private readonly files: ReviewPhotoFiles,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /** What waits comes in the order it was sent; what was decided, the newest first. */
  async list({ status, limit, cursor }: AdminReviewListQuery): Promise<AdminReviewList> {
    const oldestFirst = status === 'pending';
    const after = cursor === undefined ? undefined : decodeCursor(cursor, cursorSchema).id;
    const rows = await this.db
      .select()
      .from(productReviews)
      .where(
        and(
          eq(productReviews.status, status),
          after === undefined ? undefined : (oldestFirst ? gt : lt)(productReviews.id, after),
        ),
      )
      .orderBy((oldestFirst ? asc : desc)(productReviews.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      items: await this.toViews(page),
      nextCursor: rows.length > limit && last !== undefined ? encodeCursor({ id: last.id }) : null,
    };
  }

  /** A photo as the worker drew it, whatever staff decided about its review. */
  async photo(photoId: string, size: 'large' | 'small'): Promise<Uint8Array> {
    const [row] = await this.db
      .select({ key: reviewPhotos.key })
      .from(reviewPhotos)
      .where(eq(reviewPhotos.id, photoId));
    const content =
      row === undefined || row.key === null ? undefined : await this.photos.read(row.key, size);
    if (content === undefined) throw notFound('photo');
    return content;
  }

  /**
   * Shows the review to everybody, with these photos; the others are deleted. The person's earlier
   * review of the product, if customers saw one, goes.
   */
  async approve(id: string, request: ApproveReview, by: Moderator): Promise<AdminReview> {
    const published = await this.publishPhotos(id, request.photoIds);
    try {
      return await this.allow(id, request, by);
    } catch (error) {
      // Not approved after all (somebody was faster): nobody may see the photos.
      await this.files.settle(published);
      throw error;
    }
  }

  private allow(id: string, request: ApproveReview, by: Moderator): Promise<AdminReview> {
    return this.change(id, request.version, async (review, tx) => {
      const photos = await this.photosOf(id, tx);
      const chosen = this.chosen(photos, request.photoIds);
      // Before this one is approved: the database allows one per person.
      await this.dropEarlier(review, tx);
      const updated = await this.update(
        review,
        {
          status: 'approved',
          refusalReason: null,
          moderatedBy: by.actorId,
          moderatedAt: new Date(),
        },
        tx,
      );
      await this.keepOnly(id, photos, chosen, tx);
      await this.rate(review.productId, tx);
      await this.record('review.approved', review, { status: 'approved' }, by, tx);
      return updated;
    });
  }

  /** Keeps the review from customers, or takes it back from them. */
  async refuse(id: string, request: RefuseReview, by: Moderator): Promise<AdminReview> {
    return this.change(id, request.version, async (review, tx) => {
      const updated = await this.update(
        review,
        {
          status: 'refused',
          refusalReason: request.reason,
          moderatedBy: by.actorId,
          moderatedAt: new Date(),
        },
        tx,
      );
      const hidden = await tx
        .update(reviewPhotos)
        .set({ published: false })
        .where(and(eq(reviewPhotos.reviewId, id), eq(reviewPhotos.published, true)))
        .returning();
      await this.files.changed(id, filesOf(hidden), tx);
      if (review.status === 'approved') await this.rate(review.productId, tx);
      await this.record('review.refused', review, { status: 'refused' }, by, tx, request.reason);
      return updated;
    });
  }

  /** The shop's answer under the review; `null` takes it back. */
  async reply(id: string, request: ReplyToReview, by: Moderator): Promise<AdminReview> {
    return this.change(id, request.version, async (review, tx) => {
      if (review.status !== 'approved') {
        throw conflict(REVIEW_NOT_APPROVED, 'Customers do not see this review. Allow it first.');
      }
      const updated = await this.update(
        review,
        { reply: request.reply, repliedAt: request.reply === null ? null : new Date() },
        tx,
      );
      await this.ratings.changed(review.productId, tx);
      await this.audit.record(
        {
          action: request.reply === null ? 'review.reply_removed' : 'review.replied',
          entityType: 'product_review',
          entityId: id,
        },
        by,
        tx,
      );
      return updated;
    });
  }

  /** Runs `work` on the locked review, if nobody changed it since `version`. */
  private async change(
    id: string,
    version: number,
    work: (review: Review, tx: Transaction) => Promise<Review>,
  ): Promise<AdminReview> {
    const updated = await this.db.transaction(async (tx) => {
      const [review] = await tx
        .select()
        .from(productReviews)
        .where(eq(productReviews.id, id))
        .for('update');
      if (review === undefined) throw notFound('review');
      if (review.version !== version) {
        throw conflict('stale_version', 'Someone changed this review since you loaded it.', {
          currentVersion: review.version,
        });
      }
      return work(review, tx);
    });
    const [view] = await this.toViews([updated]);
    if (view === undefined) throw notFound('review');
    return view;
  }

  private async update(
    review: Review,
    values: Partial<typeof productReviews.$inferInsert>,
    tx: Transaction,
  ): Promise<Review> {
    const [updated] = await tx
      .update(productReviews)
      .set({ ...values, version: review.version + 1 })
      .where(eq(productReviews.id, review.id))
      .returning();
    if (updated === undefined) throw notFound('review');
    return updated;
  }

  /**
   * Copies the photos before the transaction, so that no page names one that is not there, and no
   * lock waits for the storage.
   */
  private async publishPhotos(id: string, photoIds: readonly string[]): Promise<string[]> {
    if (photoIds.length === 0) return [];
    const keys = filesOf(this.chosen(await this.photosOf(id, this.db), photoIds));
    for (const key of keys) await this.photos.publish(key);
    return keys;
  }

  private chosen(photos: readonly Photo[], photoIds: readonly string[]): Photo[] {
    if (photos.some(({ state }) => state === 'waiting')) {
      throw conflict(
        REVIEW_PHOTOS_NOT_READY,
        'The photos of this review are still being prepared. Try again in a minute.',
      );
    }
    return [...new Set(photoIds)].map((photoId, index) => {
      const photo = photos.find((candidate) => candidate.id === photoId);
      if (photo?.state === 'ready') return photo;
      throw new ValidationProblemException([
        {
          in: 'body',
          pointer: `/photoIds/${String(index)}`,
          code: 'unknown_photo',
          detail: 'This review has no such photo.',
        },
      ]);
    });
  }

  private async keepOnly(
    reviewId: string,
    photos: readonly Photo[],
    chosen: readonly Photo[],
    tx: Transaction,
  ): Promise<void> {
    const ids = chosen.map(({ id }) => id);
    const dropped = photos.filter(({ id }) => !ids.includes(id));
    if (ids.length > 0) {
      await tx.update(reviewPhotos).set({ published: true }).where(inArray(reviewPhotos.id, ids));
    }
    if (dropped.length > 0) {
      await tx.delete(reviewPhotos).where(
        inArray(
          reviewPhotos.id,
          dropped.map(({ id }) => id),
        ),
      );
    }
    // The kept ones too: whatever happened to their files meanwhile, the job puts them right.
    await this.files.changed(reviewId, filesOf(photos), tx);
  }

  private async dropEarlier(review: Review, tx: Transaction): Promise<void> {
    const earlier = await tx
      .select({ id: productReviews.id })
      .from(productReviews)
      .where(
        and(
          eq(productReviews.productId, review.productId),
          eq(productReviews.authorKey, review.authorKey),
          eq(productReviews.status, 'approved'),
          ne(productReviews.id, review.id),
        ),
      )
      .for('update');
    await deleteReviews(
      earlier.map(({ id }) => id),
      this.files,
      tx,
    );
  }

  /** Works the product's stars out again from the reviews customers see. */
  private async rate(productId: string, tx: Transaction): Promise<void> {
    await this.ratings.set(
      productId,
      async () => {
        const [row] = await tx
          .select({ count: count(), sum: sum(productReviews.rating) })
          .from(productReviews)
          .where(
            and(eq(productReviews.productId, productId), eq(productReviews.status, 'approved')),
          );
        return { count: row?.count ?? 0, sum: Number(row?.sum ?? 0) };
      },
      tx,
    );
  }

  private async record(
    action: string,
    review: Review,
    to: { status: string },
    by: Moderator,
    tx: Transaction,
    reason?: string,
  ): Promise<void> {
    await this.audit.record(
      {
        action,
        entityType: 'product_review',
        entityId: review.id,
        // Neither the text nor the name: the log is never deleted.
        changes: {
          status: { from: review.status, to: to.status },
          ...(reason !== undefined && { reason: { from: review.refusalReason, to: reason } }),
        },
      },
      by,
      tx,
    );
  }

  private photosOf(reviewId: string, executor: DbExecutor): Promise<Photo[]> {
    return executor
      .select()
      .from(reviewPhotos)
      .where(eq(reviewPhotos.reviewId, reviewId))
      .orderBy(asc(reviewPhotos.sortOrder));
  }

  private async toViews(rows: readonly Review[]): Promise<AdminReview[]> {
    if (rows.length === 0) return [];
    const products = await this.catalog.productsForStaff(rows.map(({ productId }) => productId));
    const numbers = await this.orders.numbersFor(
      rows.flatMap(({ orderId }) => (orderId === null ? [] : [orderId])),
    );
    const photos = await this.db
      .select()
      .from(reviewPhotos)
      .where(
        inArray(
          reviewPhotos.reviewId,
          rows.map(({ id }) => id),
        ),
      )
      .orderBy(asc(reviewPhotos.sortOrder));
    return rows.map((row) => {
      const product = products.get(row.productId);
      // Products are never deleted for good, and the review refers to one.
      if (product === undefined) throw new Error(`No product ${row.productId}`);
      const number = row.orderId === null ? undefined : numbers.get(row.orderId);
      return {
        id: row.id,
        product: { id: row.productId, ...product },
        author: row.authorName,
        email: row.email,
        verified: row.verified,
        order: row.orderId === null || number === undefined ? null : { id: row.orderId, number },
        rating: row.rating,
        text: row.text,
        locale: row.locale,
        status: row.status,
        refusalReason: row.refusalReason,
        reply: row.reply,
        photos: photos
          .filter(({ reviewId }) => reviewId === row.id)
          .map(({ id, state, published }) => ({ id, state, published })),
        createdAt: row.createdAt.toISOString(),
        version: row.version,
      };
    });
  }
}
