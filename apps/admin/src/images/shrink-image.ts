import { MAX_TEXT_IMAGE_BYTES, MAX_TEXT_IMAGE_HEIGHT, MAX_TEXT_IMAGE_WIDTH } from '@shop/contracts';
import type { ImageContentType } from '@shop/contracts';

export interface ShrunkImage {
  readonly file: File;
  readonly width: number;
  readonly height: number;
}

/** The first is hard to tell from the original; the others are for a photo of leaves or lace. */
const QUALITIES = [0.82, 0.65, 0.5];

/** The size an image gets in a text: as it is, or smaller in its own proportions. */
export function textImageFit(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, MAX_TEXT_IMAGE_WIDTH / width, MAX_TEXT_IMAGE_HEIGHT / height);
  const scaled = (side: number) => Math.max(1, Math.round(side * scale));
  return { width: scaled(width), height: scaled(height) };
}

/**
 * The image as a text shows it (#636): at most 1200 px wide and 1 MiB, turned the way up it is
 * shown. It is drawn anew, so nothing hidden in the file is left, such as the place. `null` when
 * the browser cannot read it.
 */
export async function shrinkImage(file: File): Promise<ShrunkImage | null> {
  let source: ImageBitmap;
  try {
    source = await createImageBitmap(file);
  } catch {
    return null;
  }
  const size = textImageFit(source.width, source.height);
  const canvas = document.createElement('canvas');
  Object.assign(canvas, size);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (context === null) return null;
  context.imageSmoothingQuality = 'high';
  context.drawImage(source, 0, 0, size.width, size.height);
  source.close();
  const content = await encoded(canvas, context, file.type !== 'image/jpeg');
  return content === null
    ? null
    : { ...size, file: new File([content], 'image', { type: content.type }) };
}

async function encoded(
  canvas: HTMLCanvasElement,
  context: CanvasRenderingContext2D,
  mayBeSeeThrough: boolean,
): Promise<Blob | null> {
  const seeThrough = mayBeSeeThrough && hasSeeThroughPixels(context);
  // Safari makes no WebP. PNG is the other type that can be see-through.
  const small =
    (await fitting(canvas, 'image/webp')) ??
    (seeThrough ? await fitting(canvas, 'image/png') : null);
  if (small !== null) return small;
  // On white, as the shop's page is: JPEG would make see-through parts black.
  context.globalCompositeOperation = 'destination-over';
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  return fitting(canvas, 'image/jpeg');
}

/** The best quality that is small enough; `null` when none is, or the browser makes another type. */
async function fitting(canvas: HTMLCanvasElement, type: ImageContentType): Promise<Blob | null> {
  for (const quality of QUALITIES) {
    const blob = await new Promise<Blob | null>((done) => {
      canvas.toBlob(done, type, quality);
    });
    if (blob?.type !== type) return null;
    if (blob.size <= MAX_TEXT_IMAGE_BYTES) return blob;
  }
  return null;
}

function hasSeeThroughPixels(context: CanvasRenderingContext2D): boolean {
  const { data } = context.getImageData(0, 0, context.canvas.width, context.canvas.height);
  for (let alpha = 3; alpha < data.length; alpha += 4) if (data[alpha] !== 255) return true;
  return false;
}
