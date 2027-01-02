import { describe, expect, it } from 'vitest';

import { imageKey, keyContentType } from './images.js';

const PRODUCT = 'products/0196a3b0-0000-7000-8000-000000000001';
const OTHER = 'products/0196a3b0-0000-7000-8000-000000000002';
/** The same id as PRODUCT: only the folder tells them apart. */
const CATEGORY = 'categories/0196a3b0-0000-7000-8000-000000000001';
const KEY_ID = '0196a3b0-0000-7000-8000-0000000000aa';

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
