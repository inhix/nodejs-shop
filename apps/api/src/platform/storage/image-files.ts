import type { ImageContentType } from '@shop/contracts';

/** What the names and the first bytes of image files say, for every bucket. */

export const IMAGE_EXTENSIONS: Readonly<Record<ImageContentType, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const TYPES_BY_EXTENSION = new Map(
  Object.entries(IMAGE_EXTENSIONS).map(([type, extension]) => [
    extension,
    type as ImageContentType,
  ]),
);

/** The image type a key promises. */
export function imageTypeOf(key: string): ImageContentType | undefined {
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
