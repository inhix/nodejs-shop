import { Inject, Injectable, Logger } from '@nestjs/common';
import { UnrecoverableError } from 'bullmq';
import { and, desc, eq, lt, not, notExists, sql } from 'drizzle-orm';
import { z } from 'zod';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { OBJECT_STORAGE } from '../platform/storage/object-storage.js';
import type { ObjectStorage } from '../platform/storage/object-storage.js';
import { photoSizes } from './catalog.schema.js';
import {
  forgetPhotoSizes,
  giveUpPhotoSizes,
  outdatedSizes,
  photoKeys,
  postponePhotoSizes,
  startPhotoSizes,
  storePhotoSizes,
  UnreadablePhotoError,
  usedPhotoKeys,
} from './photo-sizes.js';

/** Photos per run, so the queue's other jobs get their turn while many are waiting. */
const BATCH = 50;

/**
 * No new photo is begun after this long, so that a worker told to stop, which waits up to two
 * minutes for its jobs, is not cut off in the middle of one.
 */
const RUN_MS = 60 * 1000;

/** The biggest photos take under a minute, so one started this long ago stopped the worker. */
const INTERRUPTED_AFTER = sql`now() - interval '10 minutes'`;

/**
 * Makes the copies of every photo that has none yet, or an older set of sizes, newest first (ADR 0027,
 * #648, #715). One job for new photos, those from before it existed, and those an outage interrupted;
 * until it is done, the shop shows the original or the older copies.
 *
 * A photo that cannot be read fails the job once, so that staff hear of it, and is not tried again.
 * The same goes for one the worker stopped on, perhaps for lack of memory: opened again every
 * minute, it would hold up receipts, refunds and emails (#686 B1).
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
    const until = Date.now() + RUN_MS;
    let unreadable = await this.giveUpInterrupted();
    let made = 0;
    for (const key of await this.photosWithoutSizes()) {
      if (Date.now() >= until) break;
      if (!(await startPhotoSizes(this.db, key))) continue;
      try {
        await storePhotoSizes(this.db, this.storage, key);
        made += 1;
      } catch (error) {
        const unreadablePhoto = error instanceof UnreadablePhotoError;
        const inUse = (await usedPhotoKeys(this.db, [key])).has(key);
        if (unreadablePhoto && inUse) {
          await giveUpPhotoSizes(this.db, key);
          this.logger.error({ err: error, key }, 'A photo cannot be read; it is shown as it is');
          unreadable += 1;
          continue;
        }
        await (inUse ? postponePhotoSizes : forgetPhotoSizes)(this.db, key);
        // Deleted while the job ran, so its file is gone: nothing is wrong (#686 B4). Anything else,
        // such as storage being down, may pass: the job is tried again.
        if (!unreadablePhoto) throw error;
      }
    }
    if (made > 0) this.logger.log({ photos: made }, 'Made smaller photo sizes');
    if (unreadable > 0) {
      throw new UnrecoverableError(`${String(unreadable)} photos cannot be read, see the log`);
    }
  }

  /** Photos the worker stopped on: shown as they are from now on. Returns how many. */
  private async giveUpInterrupted(): Promise<number> {
    const interrupted = await this.db
      .update(photoSizes)
      .set({ startedAt: null })
      .where(lt(photoSizes.startedAt, INTERRUPTED_AFTER))
      .returning({ key: photoSizes.originalKey });
    for (const { key } of interrupted) {
      this.logger.error({ key }, 'The worker stopped while opening a photo; it is shown as it is');
    }
    return interrupted.length;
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
            .where(and(eq(photoSizes.originalKey, photos.key), not(outdatedSizes))),
        ),
      )
      .orderBy(desc(photos.addedAt), desc(photos.key))
      .limit(BATCH);
    return rows.map((row) => row.key);
  }
}
