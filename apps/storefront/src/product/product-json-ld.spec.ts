import type { ProductDetail } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import { productJsonLd, serializeJsonLd } from './product-json-ld';

const product: ProductDetail = {
  id: '01930000-0000-7000-8000-000000000001',
  slug: 'hoodie',
  name: 'Худі',
  description: 'Тепле худі',
  category: {
    id: '01930000-0000-7000-8000-000000000002',
    parentId: null,
    slug: 'clothes',
    name: 'Одяг',
    sortOrder: 0,
  },
  variants: [
    {
      id: '01930000-0000-7000-8000-000000000003',
      sku: 'HOODIE-M',
      price: { amount: 129_905, currency: 'UAH' },
      measure: 'piece',
      minQuantity: 1,
      quantityStep: 1,
      pricePerMetre: null,
      attributes: { size: 'M' },
      inStock: true,
    },
    {
      id: '01930000-0000-7000-8000-000000000004',
      sku: 'HOODIE-L',
      // 90 071 992 547 409.91 UAH: more digits than a float keeps.
      price: { amount: Number.MAX_SAFE_INTEGER, currency: 'UAH' },
      measure: 'piece',
      minQuantity: 1,
      quantityStep: 1,
      pricePerMetre: null,
      attributes: { size: 'L' },
      inStock: false,
    },
  ],
  images: [{ url: 'https://media.example.com/products/1.webp', alt: null, variantId: null }],
};

describe('productJsonLd', () => {
  it('describes the product with one offer per variant, prices in hryvnias', () => {
    expect(productJsonLd(product)).toEqual({
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: 'Худі',
      description: 'Тепле худі',
      image: ['https://media.example.com/products/1.webp'],
      offers: [
        {
          '@type': 'Offer',
          sku: 'HOODIE-M',
          price: '1299.05',
          priceCurrency: 'UAH',
          availability: 'https://schema.org/InStock',
        },
        {
          '@type': 'Offer',
          sku: 'HOODIE-L',
          price: '90071992547409.91',
          priceCurrency: 'UAH',
          availability: 'https://schema.org/OutOfStock',
        },
      ],
    });
  });

  it('leaves out a missing description and images', () => {
    const ld = productJsonLd({ ...product, description: null, images: [] });
    expect(ld).not.toHaveProperty('description');
    expect(ld).not.toHaveProperty('image');
  });
});

describe('serializeJsonLd', () => {
  it('escapes text that could close the script tag, and stays the same JSON', () => {
    const data = { name: '</script><script>alert(1)</script> & more' };
    const json = serializeJsonLd(data);

    expect(json).not.toMatch(/[<>&]/);
    expect(JSON.parse(json)).toEqual(data);
  });
});
