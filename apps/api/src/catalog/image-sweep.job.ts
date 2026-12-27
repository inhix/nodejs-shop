import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, inArray, isNotNull, lt, notExists } from 'drizzle-orm';
import { z } from 'zod';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { OBJECT_STORAGE } from '../platform/storage/object-storage.js';
import type { ObjectStorage } from '../platform/storage/object-storage.js';
import { photoSizes, productImages, products } from './catalog.schema.js';
import { textImagesInUse } from './text-images.js';
import { originalKeysOf, photoKeys, usedPhotoKeys } from './photo-sizes.js';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Where images live (`images.ts`: `products/{productId}/{keyId}.{ext}`, `categories/`, or
 * `texts/` for all texts). */
const IMAGE_PREFIXES = ['products/', 'categories/', 'texts/'] as const;

/** A file this old with no image row is left over: upload forms last 10 minutes (ADR 0015). */
export const ORPHAN_AGE_MS = DAY_MS;

/** Images of a product deleted this long ago go too (#179, decision 2). */
export const DELETED_PRODUCT_IMAGE_AGE_MS = 30 * DAY_MS;

/** Image rows removed per statement. */
const BATCH = 500;

/**
 * Removes image files nothing uses any more (ADR 0015, "Consequences"; #179), every night:
 * - images of products deleted more than 30 days ago: rows first, then files;
 * - files under `products/` and `categories/` older than a day that no product image and no
 *   category (#392) refers to: uploads never added, and files whose delete failed earlier (including in the step above).
 * - files under `texts/` (#636) older than a day that no text shows, counting the texts of
 *   products and categories deleted in the last 30 days.
 *   The smaller copies (#648) stay and go with their photo.
 *
 * Idempotent: a second run finds nothing. A file that cannot be deleted is logged and found
 * again the next night. The product rows stay: orders refer to them.
 */
@Injectable()
export class ImageSweepJob implements JobHandler<Record<string, never>> {
  readonly queue = 'housekeeping';
  readonly name = 'catalog.sweep_images';
  readonly schema = z.object({}).strict();
  readonly schedule = { everyMs: DAY_MS };

  private readonly logger = new Logger(ImageSweepJob.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  async handle(): Promise<void> {
    await this.sweep(new Date());
  }

  /** One sweep as of `at`; tests pass a later time instead of waiting a day. */
  async sweep(at: Date): Promise<void> {
    const now = at.getTime();
    const removedRows = await this.removeImagesOfDeletedProducts(
      new Date(now - DELETED_PRODUCT_IMAGE_AGE_MS),
    );
    await this.forgetCopiesOfRemovedPhotos(new Date(now - ORPHAN_AGE_MS));
    const orphans = await this.removeOrphanFiles(
      new Date(now - ORPHAN_AGE_MS),
      new Date(now - DELETED_PRODUCT_IMAGE_AGE_MS),
    );
    if (removedRows + orphans.deleted + orphans.failed > 0) {
      this.logger.log({ removedRows, ...orphans }, 'Swept unused images');
    }
  }

  /** Rows go in one statement per batch; their files are removed by the orphan step below. */
  private async removeImagesOfDeletedProducts(deletedBefore: Date): Promise<number> {
    let total = 0;
    for (;;) {
      const gone = this.db
        .select({ id: products.id })
        .from(products)
        .where(and(isNotNull(products.deletedAt), lt(products.deletedAt, deletedBefore)));
      const batch = await this.db
        .select({ id: productImages.id })
        .from(productImages)
        .where(inArray(productImages.productId, gone))
        .limit(BATCH);
      if (batch.length === 0) return total;
      await this.db.delete(productImages).where(
        inArray(
          productImages.id,
          batch.map((row) => row.id),
        ),
      );
      total += batch.length;
    }
  }

  private async removeOrphanFiles(
    olderThan: Date,
    deletedSince: Date,
  ): Promise<{ deleted: number; failed: number }> {
    const total = { deleted: 0, failed: 0 };
    for (const prefix of IMAGE_PREFIXES) {
      const swept = await this.removeOrphanFilesUnder(prefix, olderThan, (keys) =>
        prefix === 'texts/' ? textImagesInUse(this.db, keys, deletedSince) : this.usedKeys(keys),
      );
      total.deleted += swept.deleted;
      total.failed += swept.failed;
    }
    return total;
  }

  private async removeOrphanFilesUnder(
    prefix: string,
    olderThan: Date,
    usedOf: (keys: string[]) => Promise<Set<string>>,
  ): Promise<{ deleted: number; failed: number }> {
    let deleted = 0;
    let failed = 0;
    for await (const page of this.storage.list(prefix)) {
      const old = page.filter((object) => object.lastModified < olderThan).map((o) => o.key);
      if (old.length === 0) continue;
      const usedKeys = await usedOf(old);
      for (const key of old.filter((candidate) => !usedKeys.has(candidate))) {
        // Checked again just before the delete: staff may have attached it since the query
        // above (#183 I7). \`add()\` refuses uploads over an hour old, so this is a backstop.
        if ((await usedOf([key])).has(key)) continue;
        try {
          await this.storage.delete(key);
          deleted += 1;
        } catch (error) {
          failed += 1;
          this.logger.warn({ err: error, key }, 'Could not delete an unused image file');
        }
      }
    }
    return { deleted, failed };
  }

  /** Which of these files are a product's or a category's photo now, or a smaller copy of one. */
  private async usedKeys(keys: string[]): Promise<Set<string>> {
    const used = await usedPhotoKeys(this.db, [...keys, ...keys.flatMap(originalKeysOf)]);
    return new Set(
      keys.filter((key) => used.has(key) || originalKeysOf(key).some((it) => used.has(it))),
    );
  }

  /** The records of copies whose photo is gone: a photo deleted while its copies were made. */
  private async forgetCopiesOfRemovedPhotos(olderThan: Date): Promise<void> {
    const photos = photoKeys(this.db);
    await this.db
      .delete(photoSizes)
      .where(
        and(
          lt(photoSizes.createdAt, olderThan),
          notExists(
            this.db
              .select({ key: photos.key })
              .from(photos)
              .where(eq(photos.key, photoSizes.originalKey)),
          ),
        ),
      );
  }
}
