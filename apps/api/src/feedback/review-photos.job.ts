import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import type { z } from 'zod';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { envelopeSchema } from '../platform/outbox/outbox-event.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { PrivatePhotos } from '../platform/storage/private-photos.js';
import { UnreadableFileError } from '../platform/storage/redraw-photo.js';
import { reviewPhotosChanged, reviewPhotosSent } from './feedback.events.js';
import { reviewPhotos } from './feedback.schema.js';
import { REVIEW_FOLDER, ReviewPhotoFiles } from './review-photo-files.js';

const sentSchema = envelopeSchema(reviewPhotosSent);
const changedSchema = envelopeSchema(reviewPhotosChanged);

/**
 * Draws a review's photos anew (ADR 0060), so that staff can look at them. Idempotent: a photo
 * already drawn is left alone, and drawing one twice gives the same file.
 */
@Injectable()
export class RedrawReviewPhotosJob implements JobHandler<z.infer<typeof sentSchema>> {
  readonly queue = 'feedback';
  readonly name = 'feedback.redraw_review_photos';
  readonly schema = sentSchema;
  readonly consumes = reviewPhotosSent;

  private readonly logger = new Logger(RedrawReviewPhotosJob.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(PrivatePhotos) private readonly photos: PrivatePhotos,
  ) {}

  async handle({ payload }: z.infer<typeof sentSchema>): Promise<void> {
    const waiting = await this.db
      .select({ id: reviewPhotos.id, uploadKey: reviewPhotos.uploadKey })
      .from(reviewPhotos)
      .where(and(eq(reviewPhotos.reviewId, payload.reviewId), eq(reviewPhotos.state, 'waiting')))
      .orderBy(asc(reviewPhotos.sortOrder));
    for (const photo of waiting) await this.redraw(photo);
  }

  private async redraw(photo: { id: string; uploadKey: string }): Promise<void> {
    const key = await this.draw(photo);
    const saved = await this.db
      .update(reviewPhotos)
      .set(key === null ? { state: 'unreadable' } : { state: 'ready', key })
      .where(and(eq(reviewPhotos.id, photo.id), eq(reviewPhotos.state, 'waiting')))
      .returning({ id: reviewPhotos.id });
    // Gone meanwhile: the customer sent a newer review, or the account was deleted.
    if (saved.length === 0 && key !== null && !(await this.isSaved(photo.id))) {
      await this.photos.remove(key);
    }
    await this.photos.removeUpload(photo.uploadKey);
  }

  /** The key of the clean photo; null for a file that is no photo. */
  private async draw(photo: { id: string; uploadKey: string }): Promise<string | null> {
    try {
      return await this.photos.redraw(REVIEW_FOLDER, photo.uploadKey, photo.id);
    } catch (error) {
      if (!(error instanceof UnreadableFileError)) throw error;
      this.logger.warn({ photoId: photo.id }, 'A review came with a file that is no photo');
      return null;
    }
  }

  private async isSaved(photoId: string): Promise<boolean> {
    return (await this.db.$count(reviewPhotos, eq(reviewPhotos.id, photoId))) > 0;
  }
}

/** Publishes, hides and deletes the files of photos whose review changed. Idempotent. */
@Injectable()
export class SettleReviewPhotosJob implements JobHandler<z.infer<typeof changedSchema>> {
  readonly queue = 'feedback';
  readonly name = 'feedback.settle_review_photos';
  readonly schema = changedSchema;
  readonly consumes = reviewPhotosChanged;

  constructor(@Inject(ReviewPhotoFiles) private readonly files: ReviewPhotoFiles) {}

  async handle({ payload }: z.infer<typeof changedSchema>): Promise<void> {
    await this.files.settle(payload.keys);
  }
}
