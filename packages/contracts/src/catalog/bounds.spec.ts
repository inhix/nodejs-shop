import { describe, expect, it } from 'vitest';

import { paginationQuerySchema } from '../common/pagination.js';
import { localizedTextInputSchema } from '../common/localized-text.js';
import { versionSchema } from './admin-categories.js';
import { MAX_IMAGE_BYTES } from './admin-images.js';
import { createProductRequestSchema, priceInputSchema, skuSchema } from './admin-products.js';
import { storeProductListQuerySchema } from './store.js';

const CATEGORY_ID = '01938e2a-5c3b-7d4e-8f00-1a2b3c4d5e6f';

function variant(index: number) {
  return {
    sku: `SKU-${String(index)}`,
    price: { amount: 100, currency: 'UAH' },
    attributes: { size: String(index) },
  };
}

// Each bound here could be loosened with every other test green (#128, F5). They keep input
// the database cannot hold, or a client should not be able to send, out at the boundary.
describe('request bounds', () => {
  it('takes a SKU of 1–64 letters, digits, dots, hyphens and underscores, starting with a letter or digit', () => {
    expect(skuSchema.safeParse('A').success).toBe(true);
    expect(skuSchema.safeParse(`A${'b'.repeat(63)}`).success).toBe(true);
    for (const sku of ['', '-start', '.start', 'with space', `A${'b'.repeat(64)}`, 'ÄÖ']) {
      expect(skuSchema.safeParse(sku).success, sku).toBe(false);
    }
  });

  it('takes a price as whole kopiykas within the integer column', () => {
    expect(priceInputSchema.safeParse({ amount: 2_147_483_647, currency: 'UAH' }).success).toBe(
      true,
    );
    for (const amount of [1250.5, -1, 2_147_483_648]) {
      expect(priceInputSchema.safeParse({ amount, currency: 'UAH' }).success, String(amount)).toBe(
        false,
      );
    }
  });

  it('takes at most 100 variants in a new product', () => {
    const product = (count: number) => ({
      categoryId: CATEGORY_ID,
      name: { uk: 'Кросівки' },
      variants: Array.from({ length: count }, (_, index) => variant(index)),
    });
    expect(createProductRequestSchema.safeParse(product(100)).success).toBe(true);
    expect(createProductRequestSchema.safeParse(product(101)).success).toBe(false);
  });

  it('takes a version from 1', () => {
    expect(versionSchema.safeParse(1).success).toBe(true);
    expect(versionSchema.safeParse(0).success).toBe(false);
  });

  it('takes a name of at most 200 characters', () => {
    expect(localizedTextInputSchema.safeParse({ uk: 'а'.repeat(200) }).success).toBe(true);
    expect(localizedTextInputSchema.safeParse({ uk: 'а'.repeat(201) }).success).toBe(false);
  });

  it('takes a search of at most 100 characters', () => {
    expect(storeProductListQuerySchema.safeParse({ q: 'а'.repeat(100) }).success).toBe(true);
    expect(storeProductListQuerySchema.safeParse({ q: 'а'.repeat(101) }).success).toBe(false);
  });

  it('takes pages of at most 100 items', () => {
    expect(paginationQuerySchema.safeParse({ limit: '100' }).success).toBe(true);
    expect(paginationQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
  });

  it('takes images of at most 10 MiB', () => {
    expect(MAX_IMAGE_BYTES).toBe(10 * 1024 * 1024);
  });
});
