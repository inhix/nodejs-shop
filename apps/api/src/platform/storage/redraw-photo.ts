import { MAX_CUSTOMER_PHOTO_SIDE } from '@shop/contracts';

/** What a redrawn photo is stored as. */
export const REDRAWN_PHOTO_TYPE = 'image/webp';

/** The longer side of what a visitor sees when they open the photo, and of the small one in a list. */
const LARGE_SIDE = 1600;
const SMALL_SIDE = 400;

/**
 * Browsers send at most 2000 × 2000 (ADR 0060). Anything larger did not come from our page; opened
 * whole, a huge picture in a small file could stop the worker.
 */
const MAX_PIXELS = MAX_CUSTOMER_PHOTO_SIDE ** 2;

export interface RedrawnPhoto {
  readonly large: Uint8Array;
  readonly small: Uint8Array;
}

/** A file that is no picture, or too large a one: another try gives the same answer. */
export class UnreadableFileError extends Error {
  constructor(cause: unknown) {
    super('The file cannot be read as a photo', { cause });
    this.name = 'UnreadableFileError';
  }
}

/**
 * A stranger's photo drawn anew (ADR 0060): only its pixels go on, turned the way it is shown. What
 * the file said besides (place, time, phone, a thumbnail), and anything hidden in it, is gone.
 */
export async function redrawPhoto(file: Uint8Array): Promise<RedrawnPhoto> {
  // Here, because only the worker needs it. Outside the `try`: a missing library says nothing about
  // the photo.
  const { default: sharp } = await import('sharp');
  try {
    // One frame of an animation. Without `keep…`, sharp writes no metadata, in sRGB colours.
    const photo = sharp(file, { limitInputPixels: MAX_PIXELS, pages: 1 }).autoOrient();
    const at = (side: number) =>
      photo
        .clone()
        .resize({ width: side, height: side, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 80, smartSubsample: true })
        .toBuffer();
    return { large: await at(LARGE_SIDE), small: await at(SMALL_SIDE) };
  } catch (error) {
    throw new UnreadableFileError(error);
  }
}
