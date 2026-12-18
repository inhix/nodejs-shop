import { describe, expect, it } from 'vitest';

import { productImageAttributes } from './product-image-attributes';

const image = {
  url: 'https://media.example.com/products/0193/a.webp',
  alt: 'Чашка, вид збоку',
  variantId: null,
};

describe('productImageAttributes', () => {
  it('loads the API URL lazily and asynchronously, at the given size', () => {
    expect(productImageAttributes({ image, name: 'Чашка', width: 400, height: 300 })).toEqual({
      kind: 'image',
      src: image.url,
      alt: 'Чашка, вид збоку',
      width: 400,
      height: 300,
      loading: 'lazy',
      decoding: 'async',
    });
  });

  it('uses the product name when the image has no alt text', () => {
    const attributes = productImageAttributes({
      image: { ...image, alt: null },
      name: 'Чашка',
      width: 400,
      height: 400,
    });
    expect(attributes).toMatchObject({ kind: 'image', alt: 'Чашка' });
  });

  it('loads eagerly only when asked', () => {
    const input = { image, name: 'Чашка', width: 400, height: 400, loading: 'eager' } as const;
    expect(productImageAttributes(input)).toMatchObject({ loading: 'eager' });
  });

  it('is a placeholder of the same shape, named after the product, without an image', () => {
    expect(productImageAttributes({ image: null, name: 'Чашка', width: 400, height: 300 })).toEqual(
      { kind: 'placeholder', label: 'Чашка', aspectRatio: '400 / 300' },
    );
  });
});
