import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, or, sql } from 'drizzle-orm';

import { writeCatalogChanged } from '../catalog/catalog.events.js';
import type { Transaction } from '../database/drizzle.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import { productReviews, reviewPhotos } from './feedback.schema.js';
import { filesOf, ReviewPhotoFiles } from './review-photo-files.js';
import { deleteReviews } from './reviews.service.js';

/** What is left of a person's reviews when their account is deleted (ADR 0059). */
@Injectable()
export class ReviewErasure {
  constructor(
    @Inject(ReviewPhotoFiles) private readonly files: ReviewPhotoFiles,
    @Inject(OutboxService) private readonly outbox: OutboxService,
  ) {}

  /**
   * Stars and text of what customers see stay, without the name, the address, the order and the
   * photos; what they do not see is deleted. `email` only when the account had confirmed it:
   * otherwise it may be another person's.
   */
  async forgetPerson(
    person: { readonly userId: string; readonly verifiedEmail?: string },
    tx: Transaction,
  ): Promise<void> {
    const rows = await tx
      .select({
        id: productReviews.id,
        productId: productReviews.productId,
        status: productReviews.status,
      })
      .from(productReviews)
      .where(
        or(
          eq(productReviews.userId, person.userId),
          person.verifiedEmail === undefined
            ? undefined
            : eq(productReviews.email, person.verifiedEmail),
        ),
      )
      .for('update');
    const unseen = rows.filter(({ status }) => status !== 'approved').map(({ id }) => id);
    await deleteReviews(unseen, this.files, tx);

    const seen = rows.filter(({ status }) => status === 'approved');
    const [first] = seen;
    if (first === undefined) return;
    const ids = seen.map(({ id }) => id);
    await tx
      .update(productReviews)
      .set({
        userId: null,
        orderId: null,
        email: null,
        authorName: null,
        authorKey: sql`'deleted:' || ${productReviews.id}`,
        version: sql`${productReviews.version} + 1`,
      })
      .where(and(inArray(productReviews.id, ids), eq(productReviews.status, 'approved')));
    const photos = await tx
      .delete(reviewPhotos)
      .where(inArray(reviewPhotos.reviewId, ids))
      .returning();
    await this.files.changed(first.id, filesOf(photos), tx);
    // Their pages show the name until they are made anew.
    for (const productId of new Set(seen.map((review) => review.productId))) {
      await writeCatalogChanged(this.outbox, 'product', productId, tx);
    }
  }
}
