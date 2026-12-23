import { describe, expect, it } from 'vitest';

import { hasImageSignature, imageKey, keyContentType, SIGNATURE_LENGTH } from './images.js';

const PRODUCT = 'products/0196a3b0-0000-7000-8000-000000000001';
const OTHER = 'products/0196a3b0-0000-7000-8000-000000000002';
/** The same id as PRODUCT: only the folder tells them apart. */
const CATEGORY = 'categories/0196a3b0-0000-7000-8000-000000000001';
const KEY_ID = '0196a3b0-0000-7000-8000-0000000000aa';

const bytes = (...values: number[]) => Uint8Array.from(values);
const text = (value: string) => Uint8Array.from(value, (character) => character.charCodeAt(0));

const JPEG = bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1);
const PNG = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d);
const WEBP = text('RIFF\x24\x00\x00\x00WEBP');

describe('image keys', () => {
  it('puts the file under its product, with the extension of its type', () => {
    expect(imageKey(PRODUCT, KEY_ID, 'image/jpeg')).toBe(`${PRODUCT}/${KEY_ID}.jpg`);
    expect(imageKey(PRODUCT, KEY_ID, 'image/webp')).toBe(`${PRODUCT}/${KEY_ID}.webp`);
  });

  it('reads the promised type back, only for keys of the same product or category', () => {
    expect(keyContentType(imageKey(PRODUCT, KEY_ID, 'image/png'), PRODUCT)).toBe('image/png');
    expect(keyContentType(imageKey(OTHER, KEY_ID, 'image/png'), PRODUCT)).toBeUndefined();
    expect(keyContentType(imageKey(CATEGORY, KEY_ID, 'image/png'), CATEGORY)).toBe('image/png');
    expect(keyContentType(imageKey(PRODUCT, KEY_ID, 'image/png'), CATEGORY)).toBeUndefined();
    expect(keyContentType(`${PRODUCT}/${KEY_ID}.gif`, PRODUCT)).toBeUndefined();
  });
});

describe('hasImageSignature', () => {
  it('accepts each type by its first bytes', () => {
    expect(hasImageSignature(JPEG, 'image/jpeg')).toBe(true);
    expect(hasImageSignature(PNG, 'image/png')).toBe(true);
    expect(hasImageSignature(WEBP, 'image/webp')).toBe(true);
    expect(SIGNATURE_LENGTH).toBe(WEBP.length);
  });

  it('refuses a file of another type, or a renamed text file', () => {
    expect(hasImageSignature(PNG, 'image/jpeg')).toBe(false);
    expect(hasImageSignature(JPEG, 'image/webp')).toBe(false);
    expect(hasImageSignature(text('RIFF\x24\x00\x00\x00WAVE'), 'image/webp')).toBe(false);
    expect(hasImageSignature(text('<html><script'), 'image/png')).toBe(false);
    expect(hasImageSignature(new Uint8Array(), 'image/jpeg')).toBe(false);
  });
});
