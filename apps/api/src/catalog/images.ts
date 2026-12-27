import type { AdminProductImage, ImageContentType, LocalizedText } from '@shop/contracts';
import { asc, eq, inArray } from 'drizzle-orm';

import type { DbExecutor } from '../database/drizzle.js';
import type { ObjectStorage } from '../platform/storage/object-storage.js';
import { productImages } from './catalog.schema.js';
import { photoLinks } from './photo-sizes.js';

/** Product images (#84) and category images (#392): keys, file checks, the staff read model. */

/** Where the images of one product or category live, or those of all texts (#636). */
export type ImageFolder = `products/${string}` | `categories/${string}` | 'texts';

const EXTENSIONS: Readonly<Record<ImageContentType, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const TYPES_BY_EXTENSION = new Map(
  Object.entries(EXTENSIONS).map(([type, extension]) => [extension, type as ImageContentType]),
);

/** `products/{productId}/{imageKeyId}.{ext}`, or under `categories/`: the server picks it, never the browser. */
export function imageKey(
  folder: ImageFolder,
  keyId: string,
  contentType: ImageContentType,
): string {
  return `${folder}/${keyId}.${EXTENSIONS[contentType]}`;
}

/** The image type a key promises, if the key is in this folder. */
export function keyContentType(key: string, folder: ImageFolder): ImageContentType | undefined {
  return key.startsWith(`${folder}/`) ? contentTypeOf(key) : undefined;
}

/** The image type a key promises. */
export function contentTypeOf(key: string): ImageContentType | undefined {
  return TYPES_BY_EXTENSION.get(key.slice(key.lastIndexOf('.') + 1));
}

/** How many leading bytes `hasImageSignature` needs. */
export const SIGNATURE_LENGTH = 12;

/**
 * Whether a file starts the way its type says (its "magic number"), so a renamed HTML or
 * script file is never served as an image from our domain.
 */
export function hasImageSignature(start: Uint8Array, contentType: ImageContentType): boolean {
  const ascii = (from: number, to: number) => String.fromCharCode(...start.subarray(from, to));
  switch (contentType) {
    case 'image/jpeg':
      return start[0] === 0xff && start[1] === 0xd8 && start[2] === 0xff;
    case 'image/png':
      return ascii(0, 8) === '\x89PNG\r\n\x1a\n';
    case 'image/webp':
      return ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP';
  }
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
