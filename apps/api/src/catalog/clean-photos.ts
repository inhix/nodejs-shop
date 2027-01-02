import { withoutImageMetadata } from '@shop/contracts';
import { isNotNull, sql } from 'drizzle-orm';

import type { Database } from '../database/drizzle.js';
import type { ObjectStorage } from '../platform/storage/object-storage.js';
import { categories, productImages } from './catalog.schema.js';
import { imageTypeOf } from '../platform/storage/image-files.js';

export interface CleanedPhotos {
  readonly cleaned: number;
  readonly alreadyClean: number;
  /** Not a whole image, or no file: a person has to look at them. */
  readonly failed: readonly string[];
}

/**
 * Removes the hidden data from photos added before the admin did it itself (#601), each under its
 * own key, so nothing else changes. Safe to repeat.
 */
export async function cleanPhotos(db: Database, storage: ObjectStorage): Promise<CleanedPhotos> {
  // Those of deleted products too: their files are public until the sweep removes them.
  const rows = await db
    .select({ key: productImages.s3Key })
    .from(productImages)
    .unionAll(
      db
        .select({ key: sql<string>`${categories.imageKey}` })
        .from(categories)
        .where(isNotNull(categories.imageKey)),
    );
  let cleaned = 0;
  let alreadyClean = 0;
  const failed: string[] = [];
  for (const { key } of rows) {
    const type = imageTypeOf(key);
    const file = await storage.read(key);
    const clean =
      file === undefined || type === undefined ? undefined : withoutImageMetadata(file, type);
    if (file === undefined || type === undefined || clean === undefined) {
      failed.push(key);
    } else if (Buffer.compare(file, clean) === 0) {
      alreadyClean += 1;
    } else {
      await storage.write(key, clean, type);
      cleaned += 1;
    }
  }
  return { cleaned, alreadyClean, failed };
}
