import type { ImageContentType } from './admin-images.js';

/**
 * Removes what a photo file says besides the picture (#601): where and when it was taken, the
 * phone, comments, a thumbnail of the uncropped original, and pictures or video attached after it.
 *
 * Whole blocks of the file are left out and the rest is copied as it is, so the picture is not
 * compressed again and keeps its exact colours. Two things that change how it looks stay: the
 * colour profile, and which way up it is (that alone, in a new EXIF block).
 *
 * Used by the admin before a file is sent, and by the API's command for photos already stored.
 * Safe to repeat. `undefined` when the bytes are not a whole file of that type.
 */
export function withoutImageMetadata(
  file: Uint8Array,
  type: ImageContentType,
): Uint8Array<ArrayBuffer> | undefined {
  const parts = PARTS[type](file);
  if (parts === undefined) return undefined;
  return joined(parts);
}

type Parts = readonly Uint8Array[] | undefined;

const PARTS: Readonly<Record<ImageContentType, (file: Uint8Array) => Parts>> = {
  'image/jpeg': jpegParts,
  'image/png': pngParts,
  'image/webp': webpParts,
};

// JPEG: marked segments, then the compressed picture, up to the end marker.

const JPEG = {
  start: 0xd8,
  end: 0xd9,
  scan: 0xda,
  app0: 0xe0,
  app15: 0xef,
  comment: 0xfe,
} as const;

function jpegParts(file: Uint8Array): Parts {
  if (file[0] !== 0xff || file[1] !== JPEG.start) return undefined;
  const parts = [file.subarray(0, 2)];
  let turned = false;
  let at = 2;
  for (;;) {
    if (file[at] !== 0xff) return undefined;
    // Any number of FF bytes may fill the space before a marker.
    while (file[at + 1] === 0xff) at += 1;
    const marker = file[at + 1];
    if (marker === undefined) return undefined;
    // What follows the end is not this picture: a second one, or a "live" photo's video.
    if (marker === JPEG.end) return [...parts, file.subarray(at, at + 2)];
    const end = at + 2 + ((file[at + 2] ?? 0) << 8) + (file[at + 3] ?? 0);
    if (end < at + 4 || end > file.length) return undefined;
    const content = file.subarray(at + 4, end);
    if (!isJpegExtra(marker, content)) parts.push(file.subarray(at, end));
    else if (!turned && startsWith(content, EXIF_NAME)) {
      const orientation = orientationOf(content.subarray(EXIF_NAME.length));
      if (orientation !== undefined) {
        turned = true;
        const exif = joined([EXIF_NAME, orientationExif(orientation)]);
        parts.push(Uint8Array.of(0xff, 0xe1, 0, exif.length + 2), exif);
      }
    }
    at = end;
    if (marker === JPEG.scan) {
      const next = afterScan(file, at);
      if (next === undefined) return undefined;
      parts.push(file.subarray(at, next));
      at = next;
    }
  }
}

/** Application blocks and comments, except those that say how to read the colours. */
function isJpegExtra(marker: number, content: Uint8Array): boolean {
  if (marker === JPEG.comment) return true;
  if (marker < JPEG.app0 || marker > JPEG.app15) return false;
  return ![ascii('JFIF\0'), ascii('ICC_PROFILE\0'), ascii('Adobe')].some((name) =>
    startsWith(content, name),
  );
}

/** Where the next marker is: in picture data FF is followed by 00 or a restart marker (D0-D7). */
function afterScan(file: Uint8Array, from: number): number | undefined {
  for (let at = file.indexOf(0xff, from); at !== -1; at = file.indexOf(0xff, at + 1)) {
    const next = file[at + 1];
    if (next === undefined) return undefined;
    if (next !== 0x00 && next !== 0xff && !(next >= 0xd0 && next <= 0xd7)) return at;
  }
  return undefined;
}

// PNG: a signature, then chunks of length, name, content and checksum.

const PNG_SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);

/** The picture, its colours, its size in print, and animation. */
const PNG_KEPT = new Set(
  ['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'cICP', 'mDCV'].concat([
    'cLLI',
    'sBIT',
    'bKGD',
    'hIST',
    'pHYs',
    'acTL',
    'fcTL',
    'fdAT',
  ]),
);

function pngParts(file: Uint8Array): Parts {
  if (!startsWith(file, PNG_SIGNATURE)) return undefined;
  const parts = [file.subarray(0, PNG_SIGNATURE.length)];
  let at = PNG_SIGNATURE.length;
  while (at + 12 <= file.length) {
    const length = view(file).getUint32(at);
    const end = at + 12 + length;
    if (end > file.length) return undefined;
    const name = text(file, at + 4);
    if (PNG_KEPT.has(name)) parts.push(file.subarray(at, end));
    else if (name === 'eXIf') {
      const orientation = orientationOf(file.subarray(at + 8, end - 4));
      if (orientation !== undefined) parts.push(pngChunk('eXIf', orientationExif(orientation)));
    }
    if (name === 'IEND') return parts;
    at = end;
  }
  return undefined;
}

function pngChunk(name: string, content: Uint8Array): Uint8Array {
  const chunk = joined([new Uint8Array(4), ascii(name), content, new Uint8Array(4)]);
  view(chunk).setUint32(0, content.length);
  view(chunk).setUint32(chunk.length - 4, crc32(chunk.subarray(4, chunk.length - 4)));
  return chunk;
}

/** The checksum of a PNG chunk (its specification, annex D). */
function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// WebP: a RIFF header, then chunks of name, length and content, padded to an even length.

const WEBP_KEPT = new Set(['VP8 ', 'VP8L', 'ALPH', 'ANIM', 'ANMF', 'ICCP']);

/** Bits of the `VP8X` chunk that announce EXIF and XMP. */
const WEBP_EXIF = 0x08;
const WEBP_XMP = 0x04;

function webpParts(file: Uint8Array): Parts {
  if (text(file, 0) !== 'RIFF' || text(file, 8) !== 'WEBP') return undefined;
  const size = view(file).getUint32(4, true) + 8;
  if (size > file.length) return undefined;
  const chunks: Uint8Array[] = [];
  let features: Uint8Array | undefined;
  let picture = false;
  let at = 12;
  while (at + 8 <= size) {
    const name = text(file, at);
    const contentEnd = at + 8 + view(file).getUint32(at + 4, true);
    if (contentEnd > size) return undefined;
    const end = Math.min(contentEnd + (contentEnd % 2), size);
    if (name === 'VP8X' && features === undefined) {
      features = file.slice(at, end);
      features[8] = (features[8] ?? 0) & ~(WEBP_EXIF | WEBP_XMP);
      chunks.push(features);
    } else if (WEBP_KEPT.has(name)) {
      picture ||= name !== 'ALPH' && name !== 'ANIM' && name !== 'ICCP';
      chunks.push(file.subarray(at, end));
    } else if (name === 'EXIF' && features !== undefined) {
      const content = file.subarray(at + 8, contentEnd);
      // Some programs put the JPEG block's name first.
      const named = startsWith(content, EXIF_NAME);
      const orientation = orientationOf(named ? content.subarray(EXIF_NAME.length) : content);
      if (orientation !== undefined) {
        features[8] = (features[8] ?? 0) | WEBP_EXIF;
        const exif = orientationExif(orientation);
        chunks.push(ascii('EXIF'), Uint8Array.of(exif.length, 0, 0, 0), exif);
      }
    }
    at = end;
  }
  if (!picture) return undefined;
  const header = file.slice(0, 12);
  const content = chunks.reduce((total, chunk) => total + chunk.length, 0);
  view(header).setUint32(4, 4 + content, true);
  return [header, ...chunks];
}

// EXIF: a small TIFF file. Entry 0x0112 of its first list says which way up the picture is.

const EXIF_NAME = ascii('Exif\0\0');
const ORIENTATION = 0x0112;

/** 2 to 8; `undefined` for 1 (as stored), none, or a block that cannot be read. */
function orientationOf(exif: Uint8Array): number | undefined {
  const order = text(exif, 0).slice(0, 2);
  if ((order !== 'II' && order !== 'MM') || exif.length < 8) return undefined;
  const little = order === 'II';
  const tiff = view(exif);
  const list = tiff.getUint32(4, little);
  if (list + 2 > exif.length) return undefined;
  const count = tiff.getUint16(list, little);
  for (let index = 0; index < count; index += 1) {
    const entry = list + 2 + index * 12;
    if (entry + 12 > exif.length) return undefined;
    if (tiff.getUint16(entry, little) !== ORIENTATION) continue;
    const value = tiff.getUint16(entry + 8, little);
    return value >= 2 && value <= 8 ? value : undefined;
  }
  return undefined;
}

/** A TIFF file with that one entry. */
function orientationExif(orientation: number): Uint8Array {
  return Uint8Array.of(
    ...[0x4d, 0x4d, 0, 42, 0, 0, 0, 8], // big-endian, the list starts at byte 8
    ...[0, 1], // one entry
    ...[0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0], // a 16-bit number
    ...[0, 0, 0, 0], // no other list
  );
}

function ascii(value: string): Uint8Array {
  return Uint8Array.from(value, (letter) => letter.charCodeAt(0));
}

/** The four letters at a place, as PNG and WebP name their chunks. */
function text(bytes: Uint8Array, at: number): string {
  return String.fromCharCode(...bytes.subarray(at, at + 4));
}

function startsWith(bytes: Uint8Array, start: Uint8Array): boolean {
  return start.every((byte, index) => bytes[index] === byte);
}

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function joined(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const whole = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    whole.set(part, at);
    at += part.length;
  }
  return whole;
}
