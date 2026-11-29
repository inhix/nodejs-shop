import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { z } from 'zod';

import { DB_CASING } from '../../src/database/casing.js';
import {
  currency,
  id,
  moneyAmount,
  nonNegative,
  softDelete,
  timestamps,
} from '../../src/database/columns.js';

/** A test-only table built from every column convention. Never part of the real schema. */
export const widgets = pgTable(
  'widgets',
  {
    id: id(),
    name: text().notNull(),
    priceAmount: moneyAmount(),
    currency: currency(),
    ...timestamps(),
    ...softDelete(),
  },
  (table) => [nonNegative('widgets_price_amount_non_negative', table.priceAmount)],
);

/**
 * drizzle-kit's bundled snapshot types do not resolve in this project, so snapshots are read as
 * `unknown` and validated here. Objects are loose: drizzle-kit needs every field back.
 */
const snapshotSchema = z.looseObject({
  id: z.string(),
  tables: z.record(
    z.string(),
    z.looseObject({
      columns: z.record(
        z.string(),
        z.looseObject({
          type: z.string(),
          primaryKey: z.boolean(),
          notNull: z.boolean(),
          // SQL expressions are strings (`uuidv7()`, `'UAH'`); plain literals keep their JSON type.
          default: z.union([z.string(), z.number(), z.boolean()]).optional(),
        }),
      ),
      checkConstraints: z.record(z.string(), z.looseObject({ value: z.string() })),
    }),
  ),
});

export type Snapshot = z.infer<typeof snapshotSchema>;

export function parseSnapshot(json: unknown): Snapshot {
  return snapshotSchema.parse(json);
}

/** drizzle-kit's snapshot of a schema, with the app's column casing. */
export function snapshotOf(schema: Record<string, unknown>, prevId?: string): Snapshot {
  const json: unknown = generateDrizzleJson(schema, prevId, undefined, DB_CASING);
  return parseSnapshot(json);
}

/** The SQL drizzle-kit would generate to create a schema in an empty database. */
export async function createSql(schema: Record<string, unknown>): Promise<string[]> {
  const empty = snapshotOf({});
  return generateMigration(empty, snapshotOf(schema, empty.id));
}
