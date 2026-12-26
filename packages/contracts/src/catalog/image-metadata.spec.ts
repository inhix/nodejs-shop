import { describe, expect, it } from 'vitest';

import { withoutImageMetadata } from './image-metadata.js';

const bytes = (...parts: (string | readonly number[])[]) =>
  Uint8Array.from(parts.flatMap((part) => (typeof part === 'string' ? latin1(part) : [...part])));
const latin1 = (value: string) => [...Buffer.from(value, 'latin1')];
const be32 = (value: number) => [
  value >>> 24,
  (value >>> 16) & 255,
  (value >>> 8) & 255,
  value & 255,
];
const le32 = (value: number) => be32(value).reverse();

const SECRET = 'GPS 50.45N 30.52E';

/** A phone's EXIF: a make, the orientation and, after them, the place. `little` as iPhones do not. */
function exif(orientation: number, little = false): number[] {
  const n16 = (value: number) => (little ? [value, 0] : [0, value]);
  const n32 = little ? le32 : be32;
  return [
    ...(little ? latin1('II') : latin1('MM')),
    ...n16(42),
    ...n32(8),
    ...n16(2),
    ...(little ? [0x0f, 0x01] : [0x01, 0x0f]),
    ...n16(2),
    ...n32(4),
    ...latin1('Abc\0'),
    ...(little ? [0x12, 0x01] : [0x01, 0x12]),
    ...n16(3),
    ...n32(1),
    ...n16(orientation),
    0,
    0,
    ...n32(0),
    ...latin1(SECRET),
  ];
}

const has = (file: Uint8Array | undefined, value: string) =>
  file !== undefined && Buffer.from(file).includes(value, 0, 'latin1');

describe('JPEG', () => {
  const START = [0xff, 0xd8];
  const segment = (marker: number, content: readonly number[]) => [
    0xff,
    marker,
    (content.length + 2) >> 8,
    (content.length + 2) & 255,
    ...content,
  ];
  const JFIF = segment(0xe0, latin1('JFIF\0\x01\x01'));
  const COLOURS = segment(0xe2, latin1('ICC_PROFILE\0\x01\x01profile'));
  const ADOBE = segment(0xee, latin1('Adobe\0d'));
  const TABLES = segment(0xdb, [1, 2, 3]);
  // Two scans, with an escaped FF, a restart marker and fill bytes.
  const PICTURE = [
    ...segment(0xc2, [8, 0, 1]),
    ...segment(0xda, [1]),
    ...[9, 0xff, 0x00, 9, 0xff, 0xd0, 9],
    ...segment(0xc4, [5]),
    ...segment(0xda, [2]),
    ...[7, 7, 0xff, 0xff, 0xd9],
  ];
  const HIDDEN = [
    ...segment(0xe1, latin1(`http://ns.adobe.com/xap/1.0/\0${SECRET}`)),
    ...segment(0xe2, latin1(`MPF\0${SECRET}`)),
    ...segment(0xed, latin1(`Photoshop 3.0\0${SECRET}`)),
    ...segment(0xfe, latin1(SECRET)),
  ];
  const exifSegment = (content: number[]) => segment(0xe1, [...latin1('Exif\0\0'), ...content]);
  const clean = (...parts: number[][]) => withoutImageMetadata(bytes(...parts), 'image/jpeg');

  it('keeps the picture and its colours, and nothing after its end', () => {
    const cleaned = clean(
      START,
      JFIF,
      exifSegment(exif(1)),
      HIDDEN,
      COLOURS,
      ADOBE,
      TABLES,
      PICTURE,
      [...START, ...latin1(SECRET)],
    );
    expect(cleaned).toEqual(bytes(START, JFIF, COLOURS, ADOBE, TABLES, PICTURE));
  });

  it.each([false, true])('keeps which way up it is, alone (little-endian: %s)', (little) => {
    const cleaned = clean(START, exifSegment(exif(6, little)), HIDDEN, PICTURE);
    expect(has(cleaned, SECRET)).toBe(false);
    expect(has(cleaned, 'Abc')).toBe(false);
    expect(has(cleaned, '\x01\x12\0\x03\0\0\0\x01\0\x06')).toBe(true);
    // Cleaning again changes nothing.
    expect(withoutImageMetadata(cleaned ?? bytes(), 'image/jpeg')).toEqual(cleaned);
  });

  it('drops an EXIF block it cannot read', () => {
    for (const broken of [[], latin1('MM\0*\xff\xff\xff\xff'), exif(6).slice(0, 20), exif(9)]) {
      expect(clean(START, exifSegment(broken), TABLES, PICTURE)).toEqual(
        clean(START, TABLES, PICTURE),
      );
    }
  });

  it('refuses a file cut anywhere, and other bytes', () => {
    const whole = [...START, ...TABLES, ...PICTURE];
    for (let length = 0; length < whole.length; length += 1) {
      expect(clean(whole.slice(0, length))).toBeUndefined();
    }
    expect(clean(START, latin1('<script>'))).toBeUndefined();
    expect(clean(START, [0xff, 0xe1, 0, 1], PICTURE)).toBeUndefined();
  });
});

describe('PNG', () => {
  const START = [0x89, ...latin1('PNG\r\n\x1a\n')];
  const chunk = (name: string, content: number[]) => [
    ...be32(content.length),
    ...latin1(name),
    ...content,
    ...[1, 2, 3, 4],
  ];
  const HEAD = [...START, ...chunk('IHDR', [1, 2, 3]), ...chunk('iCCP', [4, 5])];
  const REST = [...chunk('IDAT', [6, 7, 8]), ...chunk('IEND', [])];
  const HIDDEN = ['tEXt', 'zTXt', 'iTXt', 'tIME', 'caBX'].flatMap((name) =>
    chunk(name, latin1(SECRET)),
  );
  const clean = (...parts: number[][]) => withoutImageMetadata(bytes(...parts), 'image/png');

  it('keeps the picture and its colours only', () => {
    expect(clean(HEAD, HIDDEN, chunk('eXIf', exif(1)), REST, latin1(SECRET))).toEqual(
      bytes(HEAD, REST),
    );
  });

  it('keeps which way up it is, in a chunk with a right checksum', () => {
    const cleaned = clean(HEAD, chunk('eXIf', exif(3)), REST);
    expect(has(cleaned, SECRET)).toBe(false);
    const at = HEAD.length;
    const length = Buffer.from(cleaned ?? []).readUInt32BE(at);
    const written = Buffer.from(cleaned ?? []).subarray(at + 4, at + 12 + length);
    expect(written.subarray(0, 4).toString()).toBe('eXIf');
    expect(written.readUInt32BE(written.length - 4)).toBe(crc32(written.subarray(0, -4)));
    expect(withoutImageMetadata(cleaned ?? bytes(), 'image/png')).toEqual(cleaned);
  });

  it('refuses a file cut anywhere, and other bytes', () => {
    const whole = [...HEAD, ...REST];
    for (let length = 0; length < whole.length; length += 1) {
      expect(clean(whole.slice(0, length))).toBeUndefined();
    }
  });
});

describe('WebP', () => {
  const chunk = (name: string, content: number[]) => [
    ...latin1(name),
    ...le32(content.length),
    ...content,
    ...(content.length % 2 === 1 ? [0] : []),
  ];
  const riff = (...chunks: number[][]) => {
    const content = [...latin1('WEBP'), ...chunks.flat()];
    return bytes('RIFF', le32(content.length), content);
  };
  const features = (flags: number) => chunk('VP8X', [flags, 0, 0, 0, 9, 0, 0, 9, 0, 0]);
  const COLOURS = chunk('ICCP', [1, 2, 3]);
  const PICTURE = chunk('VP8 ', [4, 5, 6]);
  const XMP = chunk('XMP ', latin1(SECRET));
  const clean = (file: Uint8Array) => withoutImageMetadata(file, 'image/webp');

  it('keeps the picture and its colours, and says there is nothing else', () => {
    const file = riff(features(0x2c), COLOURS, PICTURE, chunk('EXIF', exif(1)), XMP);
    expect(clean(bytes([...file], SECRET))).toEqual(riff(features(0x20), COLOURS, PICTURE));
    expect(clean(riff(PICTURE))).toEqual(riff(PICTURE));
  });

  it.each(['', 'Exif\0\0'])('keeps which way up it is, alone (named %j)', (name) => {
    const cleaned = clean(
      riff(features(0x0c), PICTURE, chunk('EXIF', [...latin1(name), ...exif(8)]), XMP),
    );
    expect(has(cleaned, SECRET)).toBe(false);
    expect(cleaned?.[20]).toBe(0x08);
    expect(has(cleaned, '\x01\x12\0\x03\0\0\0\x01\0\x08')).toBe(true);
    expect(clean(cleaned ?? bytes())).toEqual(cleaned);
  });

  it('refuses a file cut anywhere, one without a picture, and other bytes', () => {
    const whole = riff(features(0), PICTURE);
    for (let length = 0; length < whole.length; length += 1) {
      expect(clean(whole.slice(0, length))).toBeUndefined();
    }
    expect(clean(riff(features(0), COLOURS))).toBeUndefined();
    expect(clean(riff([...latin1('VP8 '), ...le32(99), 1, 2]))).toBeUndefined();
  });
});

/** From PNG's specification, bit by bit. */
function crc32(content: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of content) {
    for (let bit = 0; bit < 8; bit += 1) {
      const odd = ((crc ^ (byte >> bit)) & 1) === 1;
      crc = (crc >>> 1) ^ (odd ? 0xedb88320 : 0);
    }
  }
  return ~crc >>> 0;
}
