import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, or } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, DbExecutor } from '../database/drizzle.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import { isUploadKey, PrivatePhotos } from '../platform/storage/private-photos.js';
import type { SweepResult } from '../platform/storage/private-photos.js';
import { reviewPhotosChanged } from './feedback.events.js';
import { reviewPhotos } from './feedback.schema.js';

/** The reviews' folder in `PrivatePhotos`. */
export const REVIEW_FOLDER = 'reviews';

/** Every file name of these photos that may still exist. */
export function filesOf(
  photos: readonly { uploadKey: string; state: string; key: string | null }[],
): string[] {
  return photos.flatMap((photo) => {
    const file = photo.state === 'waiting' ? photo.uploadKey : photo.key;
    return file === null ? [] : [file];
  });
}

/** Keeps the stored files in step with the photos the database knows. */
@Injectable()
export class ReviewPhotoFiles {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(PrivatePhotos) private readonly photos: PrivatePhotos,
    @Inject(OutboxService) private readonly outbox: OutboxService,
  ) {}

  /** Call in the transaction that publishes, hides or drops the photos. */
  async changed(reviewId: string, keys: string[], tx: DbExecutor): Promise<void> {
    if (keys.length === 0) return;
    await this.outbox.write(
      reviewPhotosChanged,
      { aggregateType: 'product_review', aggregateId: reviewId, payload: { keys } },
      tx,
    );
  }

  /** Makes these files match the database: shown to everybody, only to staff, or gone. */
  async settle(keys: readonly string[]): Promise<void> {
    if (!this.photos.enabled) return;
    const { known, shown } = await this.inUse([...keys]);
    for (const key of keys) {
      if (shown.has(key)) await this.photos.publish(key);
      else if (known.has(key)) {
        if (!isUploadKey(REVIEW_FOLDER, key)) await this.photos.unpublish(key);
      } else if (isUploadKey(REVIEW_FOLDER, key)) await this.photos.removeUpload(key);
      else await this.photos.remove(key);
    }
  }

  sweep(at?: Date): Promise<SweepResult> {
    return this.photos.sweep(REVIEW_FOLDER, (keys) => this.inUse(keys), at);
  }

  private async inUse(keys: string[]): Promise<{ known: Set<string>; shown: Set<string> }> {
    if (keys.length === 0) return { known: new Set(), shown: new Set() };
    const rows = await this.db
      .select({
        uploadKey: reviewPhotos.uploadKey,
        state: reviewPhotos.state,
        key: reviewPhotos.key,
        published: reviewPhotos.published,
      })
      .from(reviewPhotos)
      .where(
        or(
          inArray(reviewPhotos.key, keys),
          and(eq(reviewPhotos.state, 'waiting'), inArray(reviewPhotos.uploadKey, keys)),
        ),
      );
    return {
      known: new Set(filesOf(rows)),
      shown: new Set(filesOf(rows.filter((row) => row.published))),
    };
  }
}
