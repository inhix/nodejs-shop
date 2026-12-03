import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { searchTerms } from '../../src/catalog/store-catalog.service.js';
import { startMigratedDatabase } from '../support/postgres.js';
import type { MigratedDatabase } from '../support/postgres.js';

/**
 * The storefront search must be able to use its indexes (#107). With sequential scans
 * switched off, Postgres uses an index wherever the query allows one; a query shape that
 * cannot use an index (the old OR across text, typos and SKUs) still scans, and the plan
 * shows it.
 */
describe('storefront search plan (real Postgres)', () => {
  let database: MigratedDatabase;

  beforeAll(async () => {
    database = await startMigratedDatabase();
  });

  afterAll(async () => {
    await database.stop();
  });

  async function planOf(query: string): Promise<string> {
    const { match } = searchTerms(query);
    return database.db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL enable_seqscan = off`);
      const result = await tx.execute(
        sql`EXPLAIN (FORMAT JSON) SELECT p.id FROM products p WHERE ${match}`,
      );
      return JSON.stringify(result.rows);
    });
  }

  it('finds candidates through the text, typo and SKU indexes, without scanning tables', async () => {
    const plan = await planOf('сукня');
    expect(plan).toContain('products_search_vector_idx');
    expect(plan).toContain('products_search_name_trgm_idx');
    expect(plan).toContain('product_variants_sku_prefix_idx');
    for (const table of ['products', 'product_variants']) {
      expect(plan).not.toMatch(new RegExp(`"Node Type":"Seq Scan"[^}]*"Relation Name":"${table}"`));
    }
  });

  it('skips the typo lookup for short queries', async () => {
    const plan = await planOf('су');
    expect(plan).toContain('products_search_vector_idx');
    expect(plan).not.toContain('products_search_name_trgm_idx');
  });
});
