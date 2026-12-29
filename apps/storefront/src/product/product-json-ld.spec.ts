import type { ProductDetail } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import { productJsonLd, serializeJsonLd } from './product-json-ld';

const product: ProductDetail = {
  id: '01930000-0000-7000-8000-000000000001',
  slug: 'hoodie',
  name: 'Худі',
  description: 'Тепле худі',
  descriptionLanguage: 'uk',
  seoTitle: null,
  seoDescription: null,
  languages: ['uk'],
  category: {
    id: '01930000-0000-7000-8000-000000000002',
    parentId: null,
    slug: 'clothes',
    name: 'Одяг',
    sortOrder: 0,
  },
  details: null,
  samplePrice: null,
  variants: [
    {
      id: '01930000-0000-7000-8000-000000000003',
      sku: 'HOODIE-M',
      price: { amount: 129_905, currency: 'UAH' },
      measure: 'piece',
      minQuantity: 1,
      quantityStep: 1,
      pricePerMetre: null,
      sale: null,
      attributes: { size: 'M' },
      colorFamilies: [],
      swatchHex: null,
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
      sale: null,
      attributes: { size: 'L' },
      colorFamilies: [],
      swatchHex: null,
      inStock: false,
    },
  ],
  images: [
    {
      url: 'https://media.example.com/products/1.webp',
      copies: [],
      large: null,
      alt: null,
      variantId: null,
    },
  ],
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

  it('prices fabric per metre, said to be for one metre (unit code MTR, #374)', () => {
    const linen = productJsonLd({
      ...product,
      variants: [
        {
          id: '01930000-0000-7000-8000-000000000005',
          sku: 'LINEN-1',
          price: { amount: 2455, currency: 'UAH' },
          measure: 'length',
          minQuantity: 5,
          quantityStep: 1,
          pricePerMetre: { amount: 24_550, currency: 'UAH' },
          sale: {
            oldPrice: { amount: 30_000, currency: 'UAH' },
            percent: 18,
            endsOn: '2027-01-15',
          },
          attributes: {},
          colorFamilies: [],
          swatchHex: null,
          inStock: true,
        },
      ],
    });
    expect(linen.offers).toEqual([
      {
        '@type': 'Offer',
        sku: 'LINEN-1',
        price: '245.50',
        priceCurrency: 'UAH',
        // The price of a sale holds until its last day (#752).
        priceValidUntil: '2027-01-15',
        priceSpecification: {
          '@type': 'UnitPriceSpecification',
          price: '245.50',
          priceCurrency: 'UAH',
          referenceQuantity: { '@type': 'QuantitativeValue', value: 1, unitCode: 'MTR' },
        },
        availability: 'https://schema.org/InStock',
      },
    ]);
  });

  it('describes the product without the marks of a formatted text (#636)', () => {
    const ld = productJsonLd({ ...product, description: '## Льон\n\nДля **суконь**' });
    expect(ld.description).toBe('Льон\nДля суконь');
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
