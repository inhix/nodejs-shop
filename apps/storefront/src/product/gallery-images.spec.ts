import { describe, expect, it } from 'vitest';

import { galleryImages } from './gallery-images';

const image = (id: string, variantId: string | null) => ({ id, variantId });

describe('galleryImages', () => {
  it("keeps the API's order when no image belongs to the variant", () => {
    const images = [image('a', null), image('b', 'other'), image('c', null)];
    expect(galleryImages(images, 'red').map((i) => i.id)).toEqual(['a', 'b', 'c']);
  });

  it("puts the selected variant's images first, each group in the API's order", () => {
    const images = [image('a', null), image('b', 'red'), image('c', 'blue'), image('d', 'red')];
    expect(galleryImages(images, 'red').map((i) => i.id)).toEqual(['b', 'd', 'a', 'c']);
    expect(galleryImages(images, 'blue').map((i) => i.id)).toEqual(['c', 'a', 'b', 'd']);
  });

  it('gives an empty gallery for a product without images', () => {
    expect(galleryImages([], 'red')).toEqual([]);
  });
});
