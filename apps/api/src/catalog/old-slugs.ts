import { eq, or, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';

import type { Transaction } from '../database/drizzle.js';
import { categories, categoryOldSlugs, productOldSlugs, products } from './catalog.schema.js';

/**
 * Remembers a product's former address, so its old links keep working (#626). `before` is null
 * for a new product. Call it after the product's own row is written: from then on nobody else
 * can take `now`, so the address no longer leads to whoever had it before.
 */
export async function rememberProductSlug(
  tx: Transaction,
  productId: string,
  before: string | null,
  now: string,
): Promise<void> {
  if (before === now) return;
  await tx.delete(productOldSlugs).where(eq(productOldSlugs.slug, now));
  if (before !== null) await tx.insert(productOldSlugs).values({ slug: before, productId });
}

/** The same for a category. */
export async function rememberCategorySlug(
  tx: Transaction,
  categoryId: string,
  before: string | null,
  now: string,
): Promise<void> {
  if (before === now) return;
  await tx.delete(categoryOldSlugs).where(eq(categoryOldSlugs.slug, now));
  if (before !== null) await tx.insert(categoryOldSlugs).values({ slug: before, categoryId });
}

/** The product with this address, now or before. One at most: a slug is never in both tables. */
export function productHasOrHadSlug(slug: string): SQL | undefined {
  return or(
    eq(products.slug, slug),
    sql`${products.id} = (SELECT product_id FROM product_old_slugs WHERE slug = ${slug})`,
  );
}

/** The same for a category. */
export function categoryHasOrHadSlug(slug: string): SQL | undefined {
  return or(
    eq(categories.slug, slug),
    sql`${categories.id} = (SELECT category_id FROM category_old_slugs WHERE slug = ${slug})`,
  );
}
