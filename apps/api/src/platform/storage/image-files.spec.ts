import { describe, expect, it } from 'vitest';

import { hasImageSignature, SIGNATURE_LENGTH } from './image-files.js';

const bytes = (...values: number[]) => Uint8Array.from(values);
const text = (value: string) => Uint8Array.from(value, (character) => character.charCodeAt(0));

const JPEG = bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1);
const PNG = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d);
const WEBP = text('RIFF\x24\x00\x00\x00WEBP');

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
