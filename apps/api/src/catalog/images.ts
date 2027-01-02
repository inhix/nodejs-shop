import type { AdminProductImage, ImageContentType, LocalizedText } from '@shop/contracts';
import { asc, eq, inArray } from 'drizzle-orm';

import type { DbExecutor } from '../database/drizzle.js';
import { IMAGE_EXTENSIONS, imageTypeOf } from '../platform/storage/image-files.js';
import type { ObjectStorage } from '../platform/storage/object-storage.js';
import { productImages } from './catalog.schema.js';
import { photoLinks } from './photo-sizes.js';

/** Product images (#84) and category images (#392): keys, file checks, the staff read model. */

/** Where the images of one product or category live, or those of all texts (#636). */
export type ImageFolder = `products/${string}` | `categories/${string}` | 'texts';

/** `products/{productId}/{imageKeyId}.{ext}`, or under `categories/`: the server picks it, never the browser. */
export function imageKey(
  folder: ImageFolder,
  keyId: string,
  contentType: ImageContentType,
): string {
  return `${folder}/${keyId}.${IMAGE_EXTENSIONS[contentType]}`;
}

/** The image type a key promises, if the key is in this folder. */
export function keyContentType(key: string, folder: ImageFolder): ImageContentType | undefined {
  return key.startsWith(`${folder}/`) ? imageTypeOf(key) : undefined;
}

export const IMAGE_COLUMNS = {
  id: productImages.id,
  productId: productImages.productId,
  variantId: productImages.variantId,
  s3Key: productImages.s3Key,
  alt: productImages.alt,
  sortOrder: productImages.sortOrder,
  version: productImages.version,
  createdAt: productImages.createdAt,
  updatedAt: productImages.updatedAt,
};

export interface ImageRow {
  id: string;
  productId: string;
  variantId: string | null;
  s3Key: string;
  alt: LocalizedText | null;
  sortOrder: number;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

/** A product's images in display order: sort order, then upload order (UUIDv7). */
export async function imagesOf(executor: DbExecutor, productId: string): Promise<ImageRow[]> {
  return executor
    .select(IMAGE_COLUMNS)
    .from(productImages)
    .where(eq(productImages.productId, productId))
    .orderBy(asc(productImages.sortOrder), asc(productImages.id));
}

/** Each product's first image (its card picture), for one page of products. */
export async function firstImages(executor: DbExecutor, productIds: readonly string[]) {
  if (productIds.length === 0) return new Map<string, never>();
  const rows = await executor
    .selectDistinctOn([productImages.productId], {
      productId: productImages.productId,
      s3Key: productImages.s3Key,
      alt: productImages.alt,
      variantId: productImages.variantId,
    })
    .from(productImages)
    .where(inArray(productImages.productId, [...productIds]))
    .orderBy(productImages.productId, asc(productImages.sortOrder), asc(productImages.id));
  return new Map(rows.map((row) => [row.productId, row]));
}

export async function toAdminImages(
  executor: DbExecutor,
  storage: ObjectStorage,
  rows: readonly ImageRow[],
): Promise<AdminProductImage[]> {
  const linkOf = await photoLinks(
    executor,
    storage,
    rows.map((row) => row.s3Key),
  );
  return rows.map((row) => ({
    id: row.id,
    productId: row.productId,
    variantId: row.variantId,
    key: row.s3Key,
    ...linkOf(row.s3Key),
    alt: row.alt,
    sortOrder: row.sortOrder,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }));
}
