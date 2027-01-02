import type { PhotoCopy } from '@shop/contracts';
import { and, eq, inArray, sql } from 'drizzle-orm';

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
const LARGEST_IN_FRAME = Math.max(...PHOTO_WIDTHS);

/**
 * Of a product's photo also one copy to look at the weave in the shop's large view (#715). Never
 * among `copies`: a sharp screen would load it for the product page.
 */
export const LARGE_PHOTO_WIDTH = 2400;

/** Raised when the sizes change: the job then makes those of every older photo again. */
export const PHOTO_SIZES_VERSION = 3;

export const PHOTO_SIZE_TYPE = 'image/webp';

/**
 * The side of the square copy of a product's photo for emails (ADR 0062), shown at 64 px. A JPEG,
 * because Outlook on Windows shows no WebP; cut to a square here, because mail programs cannot.
 */
export const EMAIL_PHOTO_SIDE = 160;
const EMAIL_PHOTO_TYPE = 'image/jpeg';

/**
 * As much as phones make: a 50 MP one's photo is 8160 × 6144. A progressive JPEG or an interlaced PNG is opened whole: at this size the
 * worst of them took 765 MB, and at twice the size they stopped the worker, which has 1 GB (#686 B1).
 */
const MAX_PIXELS = 51_000_000;

/** WebP cannot be longer than this, so a very long photo gets a narrower last copy. */
const MAX_WEBP_SIDE = 16_383;

/** Fabric is chosen by colour, so better than the usual 80 (#648, decision 3). */
const QUALITY = 85;

/** Seen enlarged, so less is enough: 0.7 to 2 MB for woven cloth, a third less than at 85 (#715). */
const LARGE_QUALITY = 75;

export interface PhotoSize {
  readonly width: number;
  readonly content: Uint8Array;
}

/** `products/{productId}/{imageKeyId}-400.webp`, beside the original `{imageKeyId}.jpg`. */
export function photoSizeKey(originalKey: string, width: number): string {
  return `${originalKey.slice(0, originalKey.lastIndexOf('.'))}-${String(width)}.webp`;
}

/** `products/{productId}/{imageKeyId}-email.jpg`, beside the original. */
export function emailPhotoKey(originalKey: string): string {
  return `${originalKey.slice(0, originalKey.lastIndexOf('.'))}-email.jpg`;
}

/** The keys the original of this file may have; none when the file is not a smaller copy. */
export function originalKeysOf(sizeKey: string): string[] {
  const start = /^(.+)-(?:\d+\.webp|email\.jpg)$/.exec(sizeKey)?.[1];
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
 * is under 1200 also gets a copy in its own size, and so does one under 2400 when `large`. The copies keep the colour profile and nothing else that
 * is hidden in the file (#601), and are turned the way the photo is shown.
 */
export async function makePhotoSizes(original: Uint8Array, large = false): Promise<PhotoSize[]> {
  // Here, because only the worker needs it; the API would load native code for nothing. Outside
  // the `try`: a missing library says nothing about the photo.
  const { default: sharp } = await import('sharp');
  try {
    const photo = sharp(original, { limitInputPixels: MAX_PIXELS }).autoOrient();
    const own = (await photo.metadata()).autoOrient;
    const shorterSide = Math.min(own.width, own.height);
    const wanted = [...PHOTO_WIDTHS, ...(large ? [LARGE_PHOTO_WIDTH] : [])];
    const longerSide = Math.max(own.width, own.height);
    const widest = Math.min(shorterSide, Math.floor((MAX_WEBP_SIDE * shorterSide) / longerSide));
    const widths = [...new Set(wanted.map((width) => Math.min(width, widest)))];
    const sizes: PhotoSize[] = [];
    // One after another: the worker has half a processor and other jobs.
    for (const width of widths) {
      const content = await photo
        .clone()
        .resize({ width, height: width, fit: 'outside' })
        .keepIccProfile()
        .webp({ quality: width > LARGEST_IN_FRAME ? LARGE_QUALITY : QUALITY, smartSubsample: true })
        .toBuffer();
      sizes.push({ width, content });
    }
    return sizes;
  } catch (error) {
    throw new UnreadablePhotoError(error);
  }
}

/**
 * The square copy for emails, on white where the photo is transparent. Made from one of the copies:
 * opening a photo of 50 MP once more would take seconds and hundreds of megabytes.
 */
export async function makeEmailPhoto(sizes: readonly PhotoSize[]): Promise<Uint8Array> {
  const source = sizes.find(({ width }) => width >= 2 * EMAIL_PHOTO_SIDE) ?? sizes.at(-1);
  const { default: sharp } = await import('sharp');
  try {
    return await sharp(source?.content)
      .resize({ width: EMAIL_PHOTO_SIDE, height: EMAIL_PHOTO_SIDE, fit: 'cover' })
      .flatten({ background: '#ffffff' })
      .keepIccProfile()
      .jpeg({ quality: QUALITY })
      .toBuffer();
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
    .returning({ widths: photoSizes.widths, emailCopy: photoSizes.emailCopy });
  if (row === undefined) return [];
  return [
    ...row.widths.map((width) => photoSizeKey(originalKey, width)),
    ...(row.emailCopy ? [emailPhotoKey(originalKey)] : []),
  ];
}

/** A photo whose sizes are to be made again: what was made is complete, but an older set. */
export const outdatedSizes = sql`(
  ${photoSizes.version} < ${PHOTO_SIZES_VERSION}
  AND ${photoSizes.startedAt} IS NULL
  AND cardinality(${photoSizes.widths}) > 0
)`;

/** Notes that a photo is about to be opened. False when that is done or being done already. */
export async function startPhotoSizes(db: DbExecutor, originalKey: string): Promise<boolean> {
  const started = await db
    .insert(photoSizes)
    .values({ originalKey, widths: [], startedAt: sql`now()`, version: PHOTO_SIZES_VERSION })
    // The older sizes stay in use until the new ones are there.
    .onConflictDoUpdate({
      target: photoSizes.originalKey,
      set: { startedAt: sql`now()`, version: PHOTO_SIZES_VERSION },
      setWhere: outdatedSizes,
    })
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
  const ofProduct = originalKey.startsWith('products/');
  const sizes = await makePhotoSizes(original, ofProduct);
  for (const { width, content } of sizes) {
    await storage.write(photoSizeKey(originalKey, width), content, PHOTO_SIZE_TYPE);
  }
  if (ofProduct) {
    await storage.write(emailPhotoKey(originalKey), await makeEmailPhoto(sizes), EMAIL_PHOTO_TYPE);
  }
  // Last: a row promises that the files are there.
  await recordPhotoSizes(
    db,
    originalKey,
    sizes.map(({ width }) => width),
    ofProduct,
  );
}

/** Another try later: the row goes, or, when older sizes are in use, is outdated again. */
export async function postponePhotoSizes(db: DbExecutor, originalKey: string): Promise<void> {
  const row = eq(photoSizes.originalKey, originalKey);
  await db.delete(photoSizes).where(and(row, sql`cardinality(${photoSizes.widths}) = 0`));
  await db
    .update(photoSizes)
    .set({ startedAt: null, version: PHOTO_SIZES_VERSION - 1 })
    .where(row);
}

/**
 * The photo cannot be read, so it is shown as it is, or in the older sizes it has, and not tried
 * again.
 */
export async function giveUpPhotoSizes(db: DbExecutor, originalKey: string): Promise<void> {
  await db
    .update(photoSizes)
    .set({ startedAt: null })
    .where(eq(photoSizes.originalKey, originalKey));
}

/** Records nothing when the photo was deleted meanwhile, and its row with it. */
async function recordPhotoSizes(
  db: DbExecutor,
  originalKey: string,
  widths: number[],
  emailCopy: boolean,
): Promise<void> {
  await db
    .update(photoSizes)
    .set({ widths, emailCopy, startedAt: null })
    .where(eq(photoSizes.originalKey, originalKey));
}

/** A photo as the API returns it: the original's address, its smaller copies and the large one. */
export interface PhotoLink {
  readonly url: string;
  readonly copies: PhotoCopy[];
  readonly large: PhotoCopy | null;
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
  return (key) => {
    const all = (widths.get(key) ?? []).map((width) => ({
      width,
      url: storage.publicUrl(photoSizeKey(key, width)),
    }));
    return {
      url: storage.publicUrl(key),
      copies: all.filter(({ width }) => width <= LARGEST_IN_FRAME),
      large: all.find(({ width }) => width > LARGEST_IN_FRAME) ?? null,
    };
  };
}

/** `imageUrl` and `imageCopies` of something that may have no photo. */
export function imageFields(link: PhotoLink | null) {
  return { imageUrl: link?.url ?? null, imageCopies: link?.copies ?? [] };
}
