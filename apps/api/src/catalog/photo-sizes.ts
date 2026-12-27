import type { PhotoCopy } from '@shop/contracts';
import { eq, inArray, sql } from 'drizzle-orm';

import type { DbExecutor } from '../database/drizzle.js';
import type { ObjectStorage } from '../platform/storage/object-storage.js';
import { categories, photoSizes, productImages } from './catalog.schema.js';

/** Smaller copies of product and category photos (ADR 0027, #648): their files and rows. */

/**
 * The copies' shorter sides: enough for a list, a card, a card on a sharp screen, and the product
 * page. The frames are square and the photo fills them, so its shorter side decides whether it is
 * sharp there (#686 B5).
 */
export const PHOTO_WIDTHS = [160, 400, 800, 1200] as const;

export const PHOTO_SIZE_TYPE = 'image/webp';

/**
 * As much as phones make. A progressive JPEG or an interlaced PNG is opened whole: at this size the
 * worst of them took 765 MB, and at twice the size they stopped the worker, which has 1 GB (#686 B1).
 */
const MAX_PIXELS = 50_000_000;

/** Fabric is chosen by colour, so better than the usual 80 (#648, decision 3). */
const QUALITY = 85;

export interface PhotoSize {
  readonly width: number;
  readonly content: Uint8Array;
}

/** `products/{productId}/{imageKeyId}-400.webp`, beside the original `{imageKeyId}.jpg`. */
export function photoSizeKey(originalKey: string, width: number): string {
  return `${originalKey.slice(0, originalKey.lastIndexOf('.'))}-${String(width)}.webp`;
}

/** The keys the original of this file may have; none when the file is not a smaller copy. */
export function originalKeysOf(sizeKey: string): string[] {
  const start = /^(.+)-\d+\.webp$/.exec(sizeKey)?.[1];
  // A key's own ID also has hyphens and digits, so what is left must still be a whole ID.
  if (start === undefined || !/\/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(start)) return [];
  return ['jpg', 'png', 'webp'].map((extension) => `${start}.${extension}`);
}

/** A file `sharp` cannot read as a photo: another try gives the same answer. */
export class UnreadablePhotoError extends Error {
  constructor(cause: unknown) {
    super('The photo cannot be read', { cause });
    this.name = 'UnreadablePhotoError';
  }
}

/**
 * The photo in every size up to its own, smallest first, and never enlarged: one whose shorter side
 * is under 1200 also gets a copy in its own size. The copies keep the colour profile and nothing else that
 * is hidden in the file (#601), and are turned the way the photo is shown.
 */
export async function makePhotoSizes(original: Uint8Array): Promise<PhotoSize[]> {
  // Here, because only the worker needs it; the API would load native code for nothing. Outside
  // the `try`: a missing library says nothing about the photo.
  const { default: sharp } = await import('sharp');
  try {
    const photo = sharp(original, { limitInputPixels: MAX_PIXELS }).autoOrient();
    const own = (await photo.metadata()).autoOrient;
    const shorterSide = Math.min(own.width, own.height);
    const widths = [...new Set(PHOTO_WIDTHS.map((width) => Math.min(width, shorterSide)))];
    const sizes: PhotoSize[] = [];
    // One after another: the worker has half a processor and other jobs.
    for (const width of widths) {
      const content = await photo
        .clone()
        .resize({ width, height: width, fit: 'outside' })
        .keepIccProfile()
        .webp({ quality: QUALITY, smartSubsample: true })
        .toBuffer();
      sizes.push({ width, content });
    }
    return sizes;
  } catch (error) {
    throw new UnreadablePhotoError(error);
  }
}

/** Every photo's key and the time it was added, of products (deleted ones too) and categories. */
export function photoKeys(db: DbExecutor) {
  return db
    .select({ key: productImages.s3Key, addedAt: productImages.createdAt })
    .from(productImages)
    .unionAll(
      db
        .select({ key: sql<string>`${categories.imageKey}`, addedAt: categories.updatedAt })
        .from(categories)
        .where(sql`${categories.imageKey} IS NOT NULL`),
    )
    .as('photos');
}

/** Which of these keys are a product's or a category's photo now. */
export async function usedPhotoKeys(db: DbExecutor, keys: string[]): Promise<Set<string>> {
  const rows = await db
    .select({ key: productImages.s3Key })
    .from(productImages)
    .where(inArray(productImages.s3Key, keys))
    .unionAll(
      db
        .select({ key: sql<string>`${categories.imageKey}` })
        .from(categories)
        .where(inArray(categories.imageKey, keys)),
    );
  return new Set(rows.map((row) => row.key));
}

/** Forgets a photo's smaller copies; the keys of their files, for the caller to delete. */
export async function forgetPhotoSizes(db: DbExecutor, originalKey: string): Promise<string[]> {
  const [row] = await db
    .delete(photoSizes)
    .where(eq(photoSizes.originalKey, originalKey))
    .returning({ widths: photoSizes.widths });
  return (row?.widths ?? []).map((width) => photoSizeKey(originalKey, width));
}

/** Notes that a photo is about to be opened. False when it has a row already. */
export async function startPhotoSizes(db: DbExecutor, originalKey: string): Promise<boolean> {
  const started = await db
    .insert(photoSizes)
    .values({ originalKey, widths: [], startedAt: sql`now()` })
    .onConflictDoNothing()
    .returning({ id: photoSizes.id });
  return started.length > 0;
}

/** Makes, stores and records the copies of a photo that was started. */
export async function storePhotoSizes(
  db: DbExecutor,
  storage: ObjectStorage,
  originalKey: string,
): Promise<void> {
  const original = await storage.read(originalKey);
  if (original === undefined) throw new UnreadablePhotoError('there is no such file');
  const sizes = await makePhotoSizes(original);
  for (const { width, content } of sizes) {
    await storage.write(photoSizeKey(originalKey, width), content, PHOTO_SIZE_TYPE);
  }
  // Last: a row promises that the files are there.
  await recordPhotoSizes(
    db,
    originalKey,
    sizes.map(({ width }) => width),
  );
}

/**
 * No widths: the photo cannot be read, so it is shown as it is and not tried again. Records nothing
 * when the photo was deleted meanwhile, and its row with it.
 */
export async function recordPhotoSizes(
  db: DbExecutor,
  originalKey: string,
  widths: number[],
): Promise<void> {
  await db
    .update(photoSizes)
    .set({ widths, startedAt: null })
    .where(eq(photoSizes.originalKey, originalKey));
}

/** A photo as the API returns it: the original's address and its smaller copies. */
export interface PhotoLink {
  readonly url: string;
  readonly copies: PhotoCopy[];
}

/** The links of these photos, by their originals' keys, with one query for all. */
export async function photoLinks(
  db: DbExecutor,
  storage: ObjectStorage,
  keys: readonly string[],
): Promise<(key: string) => PhotoLink> {
  const rows =
    keys.length === 0
      ? []
      : await db
          .select({ key: photoSizes.originalKey, widths: photoSizes.widths })
          .from(photoSizes)
          .where(inArray(photoSizes.originalKey, [...new Set(keys)]));
  const widths = new Map(rows.map((row) => [row.key, row.widths]));
  return (key) => ({
    url: storage.publicUrl(key),
    copies: (widths.get(key) ?? []).map((width) => ({
      width,
      url: storage.publicUrl(photoSizeKey(key, width)),
    })),
  });
}

/** `imageUrl` and `imageCopies` of something that may have no photo. */
export function imageFields(link: PhotoLink | null) {
  return { imageUrl: link?.url ?? null, imageCopies: link?.copies ?? [] };
}
