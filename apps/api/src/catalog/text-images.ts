import { TEXT_IMAGE_KEY_PATTERN } from '@shop/contracts';
import { gte, isNull, or, sql } from 'drizzle-orm';

import type { DbExecutor } from '../database/drizzle.js';
import { categories, products } from './catalog.schema.js';

/**
 * Which of these files a category or product text shows (#636), in any language. Texts deleted
 * before `deletedSince` no longer count. Reads every text that has an image: for the nightly
 * sweep and for a save that brings new images, not for a page.
 */
export async function textImagesInUse(
  db: DbExecutor,
  keys: readonly string[],
  deletedSince: Date,
): Promise<Set<string>> {
  if (keys.length === 0) return new Set();
  const kept = ({ deletedAt }: typeof categories | typeof products) =>
    or(isNull(deletedAt), gte(deletedAt, deletedSince));
  const result = await db.execute<{ key: string }>(sql`
    SELECT DISTINCT found[1] AS key
    FROM (
      SELECT ${categories.description} AS text FROM ${categories} WHERE ${kept(categories)}
      UNION ALL
      SELECT ${products.description} AS text FROM ${products} WHERE ${kept(products)}
    ) texts,
      regexp_matches(texts.text::text, ${TEXT_IMAGE_KEY_PATTERN}, 'g') found
    WHERE texts.text::text LIKE '%](texts/%'
      AND found[1] IN (${sql.join(
        keys.map((key) => sql`${key}`),
        sql`, `,
      )})`);
  return new Set(result.rows.map(({ key }) => key));
}
