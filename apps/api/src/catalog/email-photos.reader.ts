import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, isNull, or } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { OBJECT_STORAGE } from '../platform/storage/object-storage.js';
import type { ObjectStorage } from '../platform/storage/object-storage.js';
import { photoSizes, productImages, products, productVariants } from './catalog.schema.js';
import { emailPhotoKey } from './photo-sizes.js';

/** The photos of ordered products for emails (ADR 0062). */
@Injectable()
export class EmailPhotosReader {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  /**
   * By variant, the address of the photo the shop shows for it now: its own, else the product's
   * first. Absent when the product is deleted or has no photo, and while the photo has no copy for
   * emails: the original may have 10 MB.
   */
  async photosOf(variantIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (variantIds.length === 0) return new Map();
    const rows = await this.db
      .select({
        variantId: productVariants.id,
        ofVariant: productImages.variantId,
        key: productImages.s3Key,
        ready: photoSizes.emailCopy,
      })
      .from(productVariants)
      .innerJoin(products, eq(products.id, productVariants.productId))
      .innerJoin(
        productImages,
        and(
          eq(productImages.productId, products.id),
          // Never another variant's own: its colour would be wrong.
          or(isNull(productImages.variantId), eq(productImages.variantId, productVariants.id)),
        ),
      )
      .leftJoin(photoSizes, eq(photoSizes.originalKey, productImages.s3Key))
      .where(and(inArray(productVariants.id, [...variantIds]), isNull(products.deletedAt)))
      .orderBy(asc(productImages.sortOrder), asc(productImages.id));
    const shown = new Map<string, (typeof rows)[number]>();
    for (const row of rows) {
      const earlier = shown.get(row.variantId);
      if (earlier === undefined || (earlier.ofVariant === null && row.ofVariant !== null)) {
        shown.set(row.variantId, row);
      }
    }
    return new Map(
      [...shown.values()]
        .filter(({ ready }) => ready === true)
        .map(({ variantId, key }) => [variantId, this.storage.publicUrl(emailPhotoKey(key))]),
    );
  }
}
