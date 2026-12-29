import { describe, expect, it } from 'vitest';

import { localizedTextSchema, slugSchema } from '../common/localized-text.js';
import { adminUserSchema } from '../users/admin-users.js';
import { sessionSchema, userSchema } from '../users/users.js';
import {
  categoryDetailSchema,
  categorySchema,
  MAX_VARIANT_ATTRIBUTES,
  moneySchema,
  productDetailSchema,
  productImageSchema,
  productSummarySchema,
  productVariantSchema,
  variantAttributesSchema,
} from './catalog.js';
import { storeCategorySchema, storeProductListQuerySchema } from './store.js';

const ID = '01938e2a-5c3b-7d4e-8f00-1a2b3c4d5e6f';

describe('localized text', () => {
  it('requires Ukrainian and allows English', () => {
    expect(localizedTextSchema.parse({ uk: 'Взуття', en: 'Shoes' })).toEqual({
      uk: 'Взуття',
      en: 'Shoes',
    });
    expect(localizedTextSchema.safeParse({ en: 'Shoes' }).success).toBe(false);
    expect(localizedTextSchema.safeParse({ uk: '   ' }).success).toBe(false);
  });
});

describe('slugs', () => {
  it.each(['shoes', 'womens-shoes-2026'])('accepts %s', (slug) => {
    expect(slugSchema.safeParse(slug).success).toBe(true);
  });

  it.each(['Shoes', 'womens--shoes', '-shoes', 'взуття', 'a b'])('rejects %s', (slug) => {
    expect(slugSchema.safeParse(slug).success).toBe(false);
  });
});

describe('money', () => {
  it('is a non-negative integer in minor units with an ISO currency', () => {
    expect(moneySchema.safeParse({ amount: 125_000, currency: 'UAH' }).success).toBe(true);
    expect(moneySchema.safeParse({ amount: 1250.5, currency: 'UAH' }).success).toBe(false);
    expect(moneySchema.safeParse({ amount: -1, currency: 'UAH' }).success).toBe(false);
    expect(moneySchema.safeParse({ amount: 100, currency: 'uah' }).success).toBe(false);
  });
});

describe('variant attributes', () => {
  it('accepts short lowercase keys with string values', () => {
    expect(variantAttributesSchema.parse({ size: '42', color: 'чорний' })).toEqual({
      size: '42',
      color: 'чорний',
    });
  });

  it.each([
    ['an uppercase key', { Size: '42' }],
    ['a nested value', { size: { eu: '42' } }],
    ['a numeric value', { size: 42 }],
    ['an empty value', { size: ' ' }],
    // Shown on receipts and in the admin, where they could hide or reorder text (#141).
    ['a right-to-left override in a value', { size: 'M‮' }],
    ['a zero-width space in a value', { color: 'чор​ний' }],
    ['a control character in a value', { size: '4\u00002' }],
  ])('rejects %s', (_case, attributes) => {
    expect(variantAttributesSchema.safeParse(attributes).success).toBe(false);
  });

  it(`allows at most ${String(MAX_VARIANT_ATTRIBUTES)} attributes`, () => {
    const many = (count: number) =>
      Object.fromEntries(Array.from({ length: count }, (_, i) => [`a${String(i)}`, 'x']));
    expect(variantAttributesSchema.safeParse(many(MAX_VARIANT_ATTRIBUTES)).success).toBe(true);
    expect(variantAttributesSchema.safeParse(many(MAX_VARIANT_ATTRIBUTES + 1)).success).toBe(false);
  });
});

describe('product detail', () => {
  const detail = {
    id: ID,
    slug: 'runner-2',
    name: 'Кросівки Runner 2',
    description: null,
    descriptionLanguage: null,
    seoTitle: null,
    seoDescription: null,
    languages: ['uk'],
    category: { id: ID, parentId: null, slug: 'shoes', name: 'Взуття', sortOrder: 0 },
    details: null,
    samplePrice: null,
    variants: [
      {
        id: ID,
        sku: 'RUN-2-42',
        price: { amount: 125_000, currency: 'UAH' },
        measure: 'piece',
        minQuantity: 1,
        quantityStep: 1,
        pricePerMetre: null,
        sale: null,
        attributes: {},
        colorFamilies: [],
        swatchHex: null,
        inStock: true,
      },
    ],
    images: [
      {
        url: 'https://cdn.example.com/a.webp',
        copies: [],
        large: null,
        alt: null,
        variantId: null,
      },
    ],
  };

  it('accepts a product with text resolved to one language', () => {
    expect(productDetailSchema.parse(detail)).toEqual(detail);
  });

  it('requires at least one variant', () => {
    expect(productDetailSchema.safeParse({ ...detail, variants: [] }).success).toBe(false);
  });
});

// What customers and the signed-in user see, pinned field by field (#128, F5). A new field
// here is a deliberate change: a stock count under any name (#80, ADR 0012: customers see
// only `inStock`), or anything from a user row beyond these, would leak otherwise.
describe('what the storefront and the user endpoints expose', () => {
  it.each([
    [
      'ProductVariant',
      productVariantSchema,
      [
        'id',
        'sku',
        'price',
        'measure',
        'minQuantity',
        'quantityStep',
        'pricePerMetre',
        'sale',
        'attributes',
        'colorFamilies',
        'swatchHex',
        'inStock',
      ],
    ],
    [
      'ProductSummary',
      productSummarySchema,
      [
        'id',
        'slug',
        'name',
        'categoryId',
        'measure',
        'priceFrom',
        'sale',
        'image',
        'inStock',
        'composition',
        'widthCm',
        'swatches',
        'languages',
      ],
    ],
    [
      'ProductDetail',
      productDetailSchema,
      [
        'id',
        'slug',
        'name',
        'description',
        'descriptionLanguage',
        'seoTitle',
        'seoDescription',
        'languages',
        'category',
        'details',
        'samplePrice',
        'variants',
        'images',
      ],
    ],
    ['ProductImage', productImageSchema, ['url', 'copies', 'large', 'alt', 'variantId']],
    ['Category', categorySchema, ['id', 'parentId', 'slug', 'name', 'sortOrder']],
    [
      'CategoryDetail',
      categoryDetailSchema,
      [
        'id',
        'parentId',
        'slug',
        'name',
        'sortOrder',
        'description',
        'descriptionLanguage',
        'seoTitle',
        'seoDescription',
        'languages',
      ],
    ],
    [
      'StoreCategory',
      storeCategorySchema,
      [
        'id',
        'parentId',
        'slug',
        'name',
        'sortOrder',
        'productCount',
        'measure',
        'priceFrom',
        'imageUrl',
        'imageCopies',
        'languages',
      ],
    ],
    [
      'User',
      userSchema,
      [
        'id',
        'email',
        'firstName',
        'lastName',
        'paternalName',
        'phone',
        'role',
        'locale',
        'emailVerified',
      ],
    ],
    [
      // Staff manage accounts without the patronymic and the phone (#400).
      'AdminUser',
      adminUserSchema,
      [
        'id',
        'email',
        'firstName',
        'lastName',
        'role',
        'locale',
        'emailVerified',
        'secondFactor',
        'createdAt',
        'deletedAt',
      ],
    ],
    ['Session', sessionSchema, ['token', 'expiresAt', 'user']],
  ] as const)('%s has exactly its fields', (_name, schema, fields) => {
    expect(Object.keys(schema.shape)).toEqual(fields);
  });
});

describe('store product list query', () => {
  it('refuses an inverted price range at minPrice (#128, Q4)', () => {
    const result = storeProductListQuerySchema.safeParse({ minPrice: '5000', maxPrice: '1000' });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path)).toEqual([['minPrice']]);
  });

  it('accepts an equal or ordered range, or either end alone', () => {
    for (const query of [
      { minPrice: '1000', maxPrice: '1000' },
      { minPrice: '1000', maxPrice: '5000' },
      { minPrice: '5000' },
      { maxPrice: '1000' },
    ]) {
      expect(storeProductListQuerySchema.safeParse(query).success, JSON.stringify(query)).toBe(
        true,
      );
    }
  });

  it('takes inStock as exactly "true" or "false"', () => {
    expect(storeProductListQuerySchema.parse({ inStock: 'true' }).inStock).toBe(true);
    expect(storeProductListQuerySchema.parse({ inStock: 'false' }).inStock).toBe(false);
    expect(storeProductListQuerySchema.safeParse({ inStock: '1' }).success).toBe(false);
  });
});
