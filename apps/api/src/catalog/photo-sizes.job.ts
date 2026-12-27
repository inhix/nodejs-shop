import { Inject, Injectable, Logger } from '@nestjs/common';
import { UnrecoverableError } from 'bullmq';
import { desc, notExists, eq } from 'drizzle-orm';
import { z } from 'zod';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { OBJECT_STORAGE } from '../platform/storage/object-storage.js';
import type { ObjectStorage } from '../platform/storage/object-storage.js';
import { photoSizes } from './catalog.schema.js';
import {
  photoKeys,
  recordPhotoSizes,
  storePhotoSizes,
  UnreadablePhotoError,
} from './photo-sizes.js';

/** Photos per run, so the queue's other jobs get their turn while many are waiting. */
const BATCH = 50;

/**
 * Makes the smaller copies of every photo that has none yet, newest first (ADR 0027, #648). One job
 * for new photos, those from before it existed, and those an outage interrupted; until it is done,
 * the shop shows the original.
 *
 * A photo that cannot be read fails the job once, so that staff hear of it, and is not tried again.
 */
@Injectable()
export class PhotoSizesJob implements JobHandler<Record<string, never>> {
  readonly queue = 'housekeeping';
  readonly name = 'catalog.make_photo_sizes';
  readonly schema = z.object({}).strict();
  readonly schedule = { everyMs: 60 * 1000 };

  private readonly logger = new Logger(PhotoSizesJob.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  async handle(): Promise<void> {
    const waiting = await this.photosWithoutSizes();
    let unreadable = 0;
    for (const key of waiting) {
      try {
        await storePhotoSizes(this.db, this.storage, key);
      } catch (error) {
        // Anything else, such as storage being down, may pass: the job is tried again.
        if (!(error instanceof UnreadablePhotoError)) throw error;
        await recordPhotoSizes(this.db, key, []);
        this.logger.error({ err: error, key }, 'A photo cannot be read; it is shown as it is');
        unreadable += 1;
      }
    }
    if (waiting.length > unreadable) {
      this.logger.log({ photos: waiting.length - unreadable }, 'Made smaller photo sizes');
    }
    if (unreadable > 0) {
      throw new UnrecoverableError(`${String(unreadable)} photos cannot be read, see the log`);
    }
  }

  private async photosWithoutSizes(): Promise<string[]> {
    const photos = photoKeys(this.db);
    const rows = await this.db
      .select({ key: photos.key })
      .from(photos)
      .where(
        notExists(
          this.db
            .select({ id: photoSizes.id })
            .from(photoSizes)
            .where(eq(photoSizes.originalKey, photos.key)),
        ),
      )
      .orderBy(desc(photos.addedAt), desc(photos.key))
      .limit(BATCH);
    return rows.map((row) => row.key);
  }
}
