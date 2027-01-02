import { Inject, Injectable } from '@nestjs/common';
import { INVALID_REVIEW_TOKEN, REVIEW_EMAIL_REQUIRED, REVIEW_PHOTO_UNKNOWN } from '@shop/contracts';
import type { ReviewRequest, User } from '@shop/contracts';
import { and, eq, inArray, sql } from 'drizzle-orm';

import { CatalogService } from '../catalog/catalog.service.js';
import { DRIZZLE } from '../database/database.module.js';
import type { Database, Transaction } from '../database/drizzle.js';
import { isUniqueViolation } from '../database/errors.js';
import { ValidationProblemException } from '../http/validation.js';
import { ownerOf } from '../orders/orders.service.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import { PrivatePhotos } from '../platform/storage/private-photos.js';
import { reviewPhotosSent } from './feedback.events.js';
import { productReviews, reviewPhotos } from './feedback.schema.js';
import { PurchaseProof } from './purchase-proof.service.js';
import { authorKeyOf } from './review-author.js';
import type { ReviewAuthor } from './review-author.js';
import { filesOf, ReviewPhotoFiles } from './review-photo-files.js';

interface Sender {
  readonly author: ReviewAuthor;
  /** The order that proves the purchase. */
  readonly orderId: string | undefined;
}

function invalidField(pointer: string, code: string, detail: string): ValidationProblemException {
  return new ValidationProblemException([{ in: 'body', pointer, code, detail }]);
}

function unknownPhoto(index: number): ValidationProblemException {
  return invalidField(
    `/photos/${String(index)}`,
    REVIEW_PHOTO_UNKNOWN,
    'This photo is not there any more. Send it again.',
  );
}

/** Takes reviews from customers and visitors (#822, ADR 0059). Nobody sees one until staff allow it. */
@Injectable()
export class ReviewsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(CatalogService) private readonly catalog: CatalogService,
    @Inject(PurchaseProof) private readonly proof: PurchaseProof,
    @Inject(PrivatePhotos) private readonly photos: PrivatePhotos,
    @Inject(ReviewPhotoFiles) private readonly files: ReviewPhotoFiles,
    @Inject(OutboxService) private readonly outbox: OutboxService,
  ) {}

  /**
   * Stores the review for staff to check. A newer one takes the place of the same person's that
   * still waits; one customers already see stays until staff allow the new one. The caller hears
   * nothing of either, nor whether the shop knows the address.
   */
  async submit(slug: string, request: ReviewRequest, user: User | undefined): Promise<void> {
    const productId = await this.catalog.idOnSale(slug);
    const { author, orderId } = await this.senderOf(productId, request, user);
    for (const [index, key] of request.photos.entries()) {
      if (!(await this.photos.exists(key))) throw unknownPhoto(index);
    }
    const authorKey = authorKeyOf(author);
    await this.db.transaction(async (tx) => {
      // Two reviews sent at once: the second sees the first and replaces it.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`review:${productId}:${authorKey}`}, 0))`,
      );
      await this.dropPending(productId, authorKey, tx);
      const [row] = await tx
        .insert(productReviews)
        .values({
          productId,
          userId: author.kind === 'account' ? author.userId : null,
          orderId: orderId ?? null,
          email: author.email,
          authorName: request.name,
          authorKey,
          rating: request.rating,
          text: request.text,
          locale: request.locale,
          verified: orderId !== undefined,
        })
        .returning({ id: productReviews.id });
      if (row === undefined) throw new Error('The review was not stored');
      await this.addPhotos(row.id, request.photos, tx);
    });
  }

  private async senderOf(
    productId: string,
    request: ReviewRequest,
    user: User | undefined,
  ): Promise<Sender> {
    const sealed =
      request.token === undefined ? undefined : await this.proof.byToken(request.token, productId);
    // Said out loud: a buyer should not lose the badge without noticing.
    if (request.token !== undefined && sealed === undefined) {
      throw invalidField(
        '/token',
        INVALID_REVIEW_TOKEN,
        'This link does not prove a purchase of this product.',
      );
    }
    if (user !== undefined) {
      return {
        author: {
          kind: 'account',
          userId: user.id,
          email: user.email,
          emailVerified: user.emailVerified,
        },
        orderId: sealed?.id ?? (await this.proof.byAccount(ownerOf(user), productId)),
      };
    }
    if (sealed !== undefined) {
      return { author: { kind: 'order', email: sealed.email }, orderId: sealed.id };
    }
    if (request.email === undefined) {
      throw invalidField('/email', REVIEW_EMAIL_REQUIRED, 'An email is needed.');
    }
    // Never looked up among the orders: anybody can type it.
    return { author: { kind: 'typed', email: request.email }, orderId: undefined };
  }

  private async dropPending(productId: string, authorKey: string, tx: Transaction): Promise<void> {
    const [old] = await tx
      .select({ id: productReviews.id })
      .from(productReviews)
      .where(
        and(
          eq(productReviews.productId, productId),
          eq(productReviews.authorKey, authorKey),
          eq(productReviews.status, 'pending'),
        ),
      )
      .for('update');
    if (old === undefined) return;
    await deleteReviews([old.id], this.files, tx);
  }

  private async addPhotos(reviewId: string, keys: readonly string[], tx: Transaction) {
    if (keys.length === 0) return;
    try {
      // In a savepoint, so that the refusal below is not lost in a failed transaction.
      await tx.transaction((inner) =>
        inner
          .insert(reviewPhotos)
          .values(keys.map((uploadKey, sortOrder) => ({ reviewId, uploadKey, sortOrder }))),
      );
    } catch (error) {
      // Used by a review already: photos belong to one.
      if (isUniqueViolation(error, 'review_photos_upload_key_unique')) throw unknownPhoto(0);
      throw error;
    }
    await this.outbox.write(
      reviewPhotosSent,
      { aggregateType: 'product_review', aggregateId: reviewId, payload: { reviewId } },
      tx,
    );
  }
}

/** Deletes reviews and, from the queue, the files of their photos. */
export async function deleteReviews(
  ids: readonly string[],
  files: ReviewPhotoFiles,
  tx: Transaction,
): Promise<void> {
  const [first] = ids;
  if (first === undefined) return;
  const photos = await tx
    .delete(reviewPhotos)
    .where(inArray(reviewPhotos.reviewId, [...ids]))
    .returning();
  await tx.delete(productReviews).where(inArray(productReviews.id, [...ids]));
  await files.changed(first, filesOf(photos), tx);
}
