import { fileURLToPath } from 'node:url';

import type { LocalizedText, VariantAttributes } from '@shop/contracts';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DB_CASING } from '../../src/database/casing.js';
import { runMigrations } from '../../src/database/migrator.js';
import * as schema from '../../src/database/schema.js';
import { composeImage } from '../support/images.js';

const { categories, productImages, products, productVariants } = schema;

const MIGRATIONS = fileURLToPath(new URL('../../migrations', import.meta.url));

/** The Postgres error behind a rejected Drizzle query: its SQLSTATE and constraint name. */
async function rejection(
  query: PromiseLike<unknown>,
): Promise<{ code: string; constraint: string }> {
  try {
    await query;
  } catch (error) {
    const cause: unknown = error instanceof Error ? error.cause : undefined;
    if (cause !== null && typeof cause === 'object' && 'code' in cause && 'constraint' in cause) {
      return { code: String(cause.code), constraint: String(cause.constraint) };
    }
    throw error;
  }
  throw new Error('Expected Postgres to reject the query');
}

const CHECK_VIOLATION = '23514';
const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';
/** `ON DELETE RESTRICT` reports its own SQLSTATE, not the generic foreign key one. */
const RESTRICT_VIOLATION = '23001';

// Tests below cast with `as unknown as ...` on purpose: they send what a buggy caller could,
// to prove the database rejects it even when TypeScript is bypassed.

describe('catalog schema (real Postgres)', () => {
  let container: StartedPostgreSqlContainer;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  let counter = 0;

  const unique = (prefix: string) => {
    counter += 1;
    return `${prefix}-${String(counter)}`;
  };

  async function category(parentId: string | null = null) {
    const [row] = await db
      .insert(categories)
      .values({ slug: unique('cat'), name: { uk: 'Взуття', en: 'Shoes' }, parentId })
      .returning();
    if (row === undefined) throw new Error('No category inserted');
    return row;
  }

  async function product(categoryId: string) {
    const [row] = await db
      .insert(products)
      .values({ categoryId, slug: unique('product'), name: { uk: 'Кросівки' }, status: 'active' })
      .returning();
    if (row === undefined) throw new Error('No product inserted');
    return row;
  }

  async function variant(productId: string, sku = unique('SKU')) {
    const [row] = await db
      .insert(productVariants)
      .values({ productId, sku, priceAmount: 125_000, attributes: { size: '42' } })
      .returning();
    if (row === undefined) throw new Error('No variant inserted');
    return row;
  }

  beforeAll(async () => {
    container = await new PostgreSqlContainer(composeImage('postgres')).start();
    await runMigrations({
      databaseUrl: container.getConnectionUri(),
      migrationsFolder: MIGRATIONS,
    });
    pool = new Pool({ connectionString: container.getConnectionUri() });
    db = drizzle({ client: pool, schema, casing: DB_CASING });
  });

  afterAll(async () => {
    await pool.end();
    await container.stop();
  });

  it('stores a category tree with products, variants and images', async () => {
    const shoes = await category();
    const sneakers = await category(shoes.id);
    const item = await product(sneakers.id);
    const black = await variant(item.id);
    await variant(item.id);
    await db.insert(productImages).values([
      { productId: item.id, s3Key: unique('img'), alt: { uk: 'Кросівки' } },
      { productId: item.id, variantId: black.id, s3Key: unique('img'), sortOrder: 1 },
    ]);

    const stored = await db.query.productVariants.findMany({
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
        db
          .insert(productVariants)
          .values({ productId: item.id, sku: unique('SKU'), priceAmount: -1 }),
      ),
    ).toEqual({ code: CHECK_VIOLATION, constraint: 'product_variants_price_amount_non_negative' });
  });

  it('keeps a SKU unique even after its variant is soft-deleted', async () => {
    const item = await product((await category()).id);
    const old = await variant(item.id);
    await db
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
        db
          .insert(products)
          .values({ categoryId: parent.id, slug: item.slug, name: { uk: 'Копія' } }),
      ),
    ).toEqual({ code: UNIQUE_VIOLATION, constraint: 'products_slug_unique' });
    expect(
      await rejection(
        db.insert(products).values({ categoryId: parent.id, slug: 'Bad Slug', name: { uk: 'Х' } }),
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
        db
          .insert(categories)
          .values({ slug: unique('cat'), name: name as unknown as LocalizedText }),
      ),
    ).toEqual({ code: CHECK_VIOLATION, constraint: 'categories_name_localized' });
  });

  it('rejects an unknown product status', async () => {
    const parent = await category();
    expect(
      await rejection(
        db.insert(products).values({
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
        db.insert(productVariants).values({
          productId: item.id,
          sku: unique('SKU'),
          priceAmount: 100,
          attributes: ['size', '42'] as unknown as VariantAttributes,
        }),
      ),
    ).toEqual({ code: CHECK_VIOLATION, constraint: 'product_variants_attributes_object' });
  });

  it("rejects an image showing another product's variant", async () => {
    const parent = await category();
    const first = await product(parent.id);
    const otherVariant = await variant((await product(parent.id)).id);
    expect(
      await rejection(
        db.insert(productImages).values({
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
    expect(await rejection(db.delete(categories).where(eq(categories.id, parent.id)))).toEqual({
      code: RESTRICT_VIOLATION,
      constraint: 'products_category_id_categories_id_fk',
    });
    expect(await rejection(db.delete(products).where(eq(products.id, item.id)))).toEqual({
      code: RESTRICT_VIOLATION,
      constraint: 'product_variants_product_id_products_id_fk',
    });
  });

  it('rejects a category that is its own parent', async () => {
    const self = await category();
    expect(
      await rejection(
        db.update(categories).set({ parentId: self.id }).where(eq(categories.id, self.id)),
      ),
    ).toEqual({ code: CHECK_VIOLATION, constraint: 'categories_not_own_parent' });
  });
});
