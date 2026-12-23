import type {
  ColorFamily,
  FibreGroup,
  LocalizedText,
  Pattern,
  VariantAttributes,
} from '@shop/contracts';
import { randomUUID } from 'node:crypto';

import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  categories,
  productDetails,
  productImages,
  products,
  productVariants,
} from '../../src/database/schema.js';
import {
  CHECK_VIOLATION,
  FOREIGN_KEY_VIOLATION,
  rejection,
  RESTRICT_VIOLATION,
  createTestDatabase,
  UNIQUE_VIOLATION,
} from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

// Tests below cast with `as unknown as ...` on purpose: they send what a buggy caller could,
// to prove the database rejects it even when TypeScript is bypassed.

describe('catalog schema (real Postgres)', () => {
  let database: MigratedDatabase;
  let counter = 0;
  const db = () => database.db;

  const unique = (prefix: string) => {
    counter += 1;
    return `${prefix}-${String(counter)}`;
  };

  async function category(parentId: string | null = null) {
    const [row] = await db()
      .insert(categories)
      .values({ slug: unique('cat'), name: { uk: 'Взуття', en: 'Shoes' }, parentId })
      .returning();
    if (row === undefined) throw new Error('No category inserted');
    return row;
  }

  async function product(categoryId: string) {
    const [row] = await db()
      .insert(products)
      .values({ categoryId, slug: unique('product'), name: { uk: 'Кросівки' }, status: 'active' })
      .returning();
    if (row === undefined) throw new Error('No product inserted');
    return row;
  }

  async function variant(productId: string, sku = unique('SKU')) {
    const [row] = await db()
      .insert(productVariants)
      .values({ productId, sku, priceAmount: 125_000, attributes: { size: '42' } })
      .returning();
    if (row === undefined) throw new Error('No variant inserted');
    return row;
  }

  beforeAll(async () => {
    database = await createTestDatabase();
  });

  afterAll(async () => {
    await database.stop();
  });

  it('stores a category tree with products, variants and images', async () => {
    const shoes = await category();
    const sneakers = await category(shoes.id);
    const item = await product(sneakers.id);
    const black = await variant(item.id);
    await variant(item.id);
    await db()
      .insert(productImages)
      .values([
        { productId: item.id, s3Key: unique('img'), alt: { uk: 'Кросівки' } },
        { productId: item.id, variantId: black.id, s3Key: unique('img'), sortOrder: 1 },
      ]);

    const stored = await db().query.productVariants.findMany({
      where: eq(productVariants.productId, item.id),
    });
    expect(stored).toHaveLength(2);
    expect(stored[0]).toMatchObject({
      currency: 'UAH',
      attributes: { size: '42' },
      deletedAt: null,
    });
  });

  it('rejects a negative price', async () => {
    const item = await product((await category()).id);
    expect(
      await rejection(
        db()
          .insert(productVariants)
          .values({ productId: item.id, sku: unique('SKU'), priceAmount: -1 }),
      ),
    ).toEqual({ code: CHECK_VIOLATION, constraint: 'product_variants_price_amount_non_negative' });
  });

  it('refuses a price in any currency but UAH (#111)', async () => {
    const item = await product((await category()).id);
    expect(
      await rejection(
        db()
          .insert(productVariants)
          .values({ productId: item.id, sku: unique('EUR'), priceAmount: 100, currency: 'EUR' }),
      ),
    ).toEqual({ code: CHECK_VIOLATION, constraint: 'product_variants_currency_uah' });
  });

  it('keeps pieces counted one by one and fabric within a 100 m line (ADR 0032)', async () => {
    const item = await product((await category()).id);
    const variant = (values: Partial<typeof productVariants.$inferInsert>) =>
      rejection(
        db()
          .insert(productVariants)
          .values({ productId: item.id, sku: unique('LEN'), priceAmount: 100, ...values }),
      );
    expect(await variant({ minQuantity: 2 })).toEqual({
      code: CHECK_VIOLATION,
      constraint: 'product_variants_quantities_fit_measure',
    });
    expect(await variant({ measure: 'length', quantityStep: 1001 })).toEqual({
      code: CHECK_VIOLATION,
      constraint: 'product_variants_quantities_fit_measure',
    });
    expect(await variant({ measure: 'length', minQuantity: 0 })).toEqual({
      code: CHECK_VIOLATION,
      constraint: 'product_variants_min_quantity_positive',
    });
    // Only the two measures the contract knows.
    expect(await variant({ measure: 'metre' as 'length' })).toEqual({
      code: CHECK_VIOLATION,
      constraint: 'product_variants_measure_known',
    });
  });

  it('gives every variant without a measure the piece defaults (ADR 0032)', async () => {
    const item = await product((await category()).id);
    const [row] = await db()
      .insert(productVariants)
      .values({ productId: item.id, sku: unique('OLD'), priceAmount: 100 })
      .returning();
    expect(row).toMatchObject({ measure: 'piece', minQuantity: 1, quantityStep: 1 });
  });

  it('serves a category listing in id order from its index (#111)', async () => {
    const plan = await db().transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL enable_seqscan = off`);
      const result = await tx.execute(sql`
        EXPLAIN (FORMAT JSON)
        SELECT id FROM products
        WHERE category_id = ${randomUUID()} AND status = 'active' AND deleted_at IS NULL
        ORDER BY id DESC LIMIT 20`);
      return JSON.stringify(result.rows);
    });
    expect(plan).toContain('products_listing_idx');
    // Read in index order: no separate sort step.
    expect(plan).not.toContain('"Node Type":"Sort"');
  });

  it('keeps a SKU unique even after its variant is soft-deleted', async () => {
    const item = await product((await category()).id);
    const old = await variant(item.id);
    await db()
      .update(productVariants)
      .set({ deletedAt: new Date() })
      .where(eq(productVariants.id, old.id));
    expect(await rejection(variant(item.id, old.sku))).toEqual({
      code: UNIQUE_VIOLATION,
      constraint: 'product_variants_sku_unique',
    });
  });

  it('rejects a duplicate or malformed slug', async () => {
    const parent = await category();
    const item = await product(parent.id);
    expect(
      await rejection(
        db()
          .insert(products)
          .values({ categoryId: parent.id, slug: item.slug, name: { uk: 'Копія' } }),
      ),
    ).toEqual({ code: UNIQUE_VIOLATION, constraint: 'products_slug_unique' });
    expect(
      await rejection(
        db()
          .insert(products)
          .values({ categoryId: parent.id, slug: 'Bad Slug', name: { uk: 'Х' } }),
      ),
    ).toEqual({ code: CHECK_VIOLATION, constraint: 'products_slug_format' });
  });

  it.each([
    ['without uk', { en: 'Shoes' }],
    ['with empty uk', { uk: '  ' }],
    ['with a non-string uk', { uk: 5 }],
    ['that is not an object', 'Взуття'],
  ])('rejects a name %s', async (_case, name) => {
    expect(
      await rejection(
        db()
          .insert(categories)
          .values({ slug: unique('cat'), name: name as unknown as LocalizedText }),
      ),
    ).toEqual({ code: CHECK_VIOLATION, constraint: 'categories_name_localized' });
  });

  it('rejects an unknown product status', async () => {
    const parent = await category();
    expect(
      await rejection(
        db()
          .insert(products)
          .values({
            categoryId: parent.id,
            slug: unique('product'),
            name: { uk: 'Х' },
            status: 'deleted' as unknown as 'draft',
          }),
      ),
    ).toEqual({ code: CHECK_VIOLATION, constraint: 'products_status_valid' });
  });

  it('rejects variant attributes that are not an object', async () => {
    const item = await product((await category()).id);
    expect(
      await rejection(
        db()
          .insert(productVariants)
          .values({
            productId: item.id,
            sku: unique('SKU'),
            priceAmount: 100,
            attributes: ['size', '42'] as unknown as VariantAttributes,
          }),
      ),
    ).toEqual({ code: CHECK_VIOLATION, constraint: 'product_variants_attributes_object' });
  });

  describe('details and colours (ADR 0033)', () => {
    it('keeps details whole: a composition with its group, ranges, a known pattern', async () => {
      const item = await product((await category()).id);
      await db()
        .insert(productDetails)
        .values({
          productId: item.id,
          composition: [{ fibre: 'linen', percent: 100 }],
          fibreGroup: 'linen',
          widthCm: 150,
          densityGsm: 185,
          pattern: 'plain',
          care: { uk: 'Прати при 30 °C' },
        });
      const insert = (values: Partial<typeof productDetails.$inferInsert>) =>
        rejection(
          db()
            .insert(productDetails)
            .values({ productId: item.id, ...values }),
        );
      const other = (await product((await category()).id)).id;
      const insertOther = (values: Partial<typeof productDetails.$inferInsert>) =>
        rejection(
          db()
            .insert(productDetails)
            .values({ productId: other, ...values }),
        );
      expect(await insertOther({ fibreGroup: 'cotton' })).toEqual({
        code: CHECK_VIOLATION,
        constraint: 'product_details_fibre_group_with_composition',
      });
      expect(await insertOther({ composition: [{ fibre: 'cotton', percent: 100 }] })).toEqual({
        code: CHECK_VIOLATION,
        constraint: 'product_details_fibre_group_with_composition',
      });
      expect(
        await insertOther({
          composition: [{ fibre: 'cotton', percent: 100 }],
          fibreGroup: 'hemp' as unknown as FibreGroup,
        }),
      ).toEqual({ code: CHECK_VIOLATION, constraint: 'product_details_fibre_group_valid' });
      expect(await insertOther({ widthCm: 29 })).toEqual({
        code: CHECK_VIOLATION,
        constraint: 'product_details_width_cm_range',
      });
      expect(await insertOther({ densityGsm: 1001 })).toEqual({
        code: CHECK_VIOLATION,
        constraint: 'product_details_density_gsm_range',
      });
      expect(await insertOther({ pattern: 'paisley' as unknown as Pattern })).toEqual({
        code: CHECK_VIOLATION,
        constraint: 'product_details_pattern_valid',
      });
      expect(
        await insertOther({ composition: { cotton: 100 } as unknown as [], fibreGroup: 'cotton' }),
      ).toEqual({ code: CHECK_VIOLATION, constraint: 'product_details_composition_array' });
      expect(await insertOther({ extra: { label: 'x' } as unknown as [] })).toEqual({
        code: CHECK_VIOLATION,
        constraint: 'product_details_extra_array',
      });
      expect(await insertOther({ care: { en: 'Wash' } as unknown as LocalizedText })).toEqual({
        code: CHECK_VIOLATION,
        constraint: 'product_details_care_localized',
      });
      // One row per product, and only for a product that exists.
      expect(await insert({})).toMatchObject({ constraint: 'product_details_pkey' });
      expect(
        await rejection(db().insert(productDetails).values({ productId: randomUUID() })),
      ).toMatchObject({ code: FOREIGN_KEY_VIOLATION });
    });

    it('takes up to two known colour families and a lower-case shade', async () => {
      const item = await product((await category()).id);
      const withColour = (colorFamilies: string[], swatchHex: string | null = null) =>
        db()
          .insert(productVariants)
          .values({
            productId: item.id,
            sku: unique('SKU'),
            priceAmount: 100,
            colorFamilies: colorFamilies as ColorFamily[],
            swatchHex,
          });
      await withColour(['blue', 'white'], '#26324a');
      expect(await rejection(withColour(['navy']))).toEqual({
        code: CHECK_VIOLATION,
        constraint: 'product_variants_color_families_known',
      });
      expect(await rejection(withColour(['blue', 'white', 'red']))).toEqual({
        code: CHECK_VIOLATION,
        constraint: 'product_variants_color_families_known',
      });
      expect(await rejection(withColour([], '#26324A'))).toEqual({
        code: CHECK_VIOLATION,
        constraint: 'product_variants_swatch_hex_format',
      });
    });
  });

  it("rejects an image showing another product's variant", async () => {
    const parent = await category();
    const first = await product(parent.id);
    const otherVariant = await variant((await product(parent.id)).id);
    expect(
      await rejection(
        db()
          .insert(productImages)
          .values({
            productId: first.id,
            variantId: otherVariant.id,
            s3Key: unique('img'),
          }),
      ),
    ).toEqual({ code: FOREIGN_KEY_VIOLATION, constraint: 'product_images_variant_of_product_fk' });
  });

  it('refuses to delete a category with products or a product with variants', async () => {
    const parent = await category();
    const item = await product(parent.id);
    await variant(item.id);
    expect(await rejection(db().delete(categories).where(eq(categories.id, parent.id)))).toEqual({
      code: RESTRICT_VIOLATION,
      constraint: 'products_category_id_categories_id_fk',
    });
    expect(await rejection(db().delete(products).where(eq(products.id, item.id)))).toEqual({
      code: RESTRICT_VIOLATION,
      constraint: 'product_variants_product_id_products_id_fk',
    });
  });

  it('rejects a category that is its own parent', async () => {
    const self = await category();
    expect(
      await rejection(
        db().update(categories).set({ parentId: self.id }).where(eq(categories.id, self.id)),
      ),
    ).toEqual({ code: CHECK_VIOLATION, constraint: 'categories_not_own_parent' });
  });
});
