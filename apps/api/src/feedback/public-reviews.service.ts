import { Inject, Injectable } from '@nestjs/common';
import type { StoreReviewList, StoreReviewListQuery } from '@shop/contracts';
import { and, asc, count, desc, eq, inArray, lt } from 'drizzle-orm';
import { z } from 'zod';

import { CatalogService } from '../catalog/catalog.service.js';
import { averageRating } from '../catalog/product-ratings.service.js';
import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { decodeCursor, encodeCursor } from '../http/cursor.js';
import { PrivatePhotos, smallPhotoKey } from '../platform/storage/private-photos.js';
import { productReviews, reviewPhotos } from './feedback.schema.js';

const STARS = [1, 2, 3, 4, 5] as const;

const cursorSchema = z.strictObject({ id: z.uuid() });

/** What everybody reads on a product's page: only what staff allowed (#822). */
@Injectable()
export class PublicReviews {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(CatalogService) private readonly catalog: CatalogService,
    @Inject(PrivatePhotos) private readonly photos: PrivatePhotos,
  ) {}

  async list(slug: string, { limit, cursor }: StoreReviewListQuery): Promise<StoreReviewList> {
    const productId = await this.catalog.idOnSale(slug);
    const after = cursor === undefined ? undefined : decodeCursor(cursor, cursorSchema).id;
    // Field by field: an address or an order must not slip into the answer.
    const rows = await this.db
      .select({
        id: productReviews.id,
        author: productReviews.authorName,
        verified: productReviews.verified,
        rating: productReviews.rating,
        text: productReviews.text,
        locale: productReviews.locale,
        reply: productReviews.reply,
        createdAt: productReviews.createdAt,
      })
      .from(productReviews)
      .where(
        and(
          eq(productReviews.productId, productId),
          eq(productReviews.status, 'approved'),
          after === undefined ? undefined : lt(productReviews.id, after),
        ),
      )
      .orderBy(desc(productReviews.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const photos = await this.photosOf(page.map(({ id }) => id));
    const last = page.at(-1);
    return {
      items: page.map((row) => ({
        ...row,
        photos: photos.get(row.id) ?? [],
        createdAt: row.createdAt.toISOString(),
      })),
      nextCursor: rows.length > limit && last !== undefined ? encodeCursor({ id: last.id }) : null,
      summary: await this.summary(productId),
      photosAccepted: this.photos.enabled,
    };
  }

  private async summary(productId: string): Promise<StoreReviewList['summary']> {
    const rows = await this.db
      .select({ rating: productReviews.rating, count: count() })
      .from(productReviews)
      .where(and(eq(productReviews.productId, productId), eq(productReviews.status, 'approved')))
      .groupBy(productReviews.rating);
    const stars = STARS.map((star) => rows.find(({ rating }) => rating === star)?.count ?? 0);
    const total = rows.reduce((all, row) => all + row.count, 0);
    if (total === 0) return null;
    const sum = rows.reduce((all, row) => all + row.count * row.rating, 0);
    return { count: total, average: averageRating(sum, total), stars };
  }

  private async photosOf(reviewIds: readonly string[]) {
    const byReview = new Map<string, { url: string; smallUrl: string }[]>();
    if (reviewIds.length === 0) return byReview;
    const rows = await this.db
      .select({ reviewId: reviewPhotos.reviewId, key: reviewPhotos.key })
      .from(reviewPhotos)
      .where(and(inArray(reviewPhotos.reviewId, [...reviewIds]), eq(reviewPhotos.published, true)))
      .orderBy(asc(reviewPhotos.sortOrder));
    for (const { reviewId, key } of rows) {
      if (key === null) continue;
      const links = byReview.get(reviewId) ?? [];
      links.push({
        url: this.photos.publicUrl(key),
        smallUrl: this.photos.publicUrl(smallPhotoKey(key)),
      });
      byReview.set(reviewId, links);
    }
    return byReview;
  }
}
