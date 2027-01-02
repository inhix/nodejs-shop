import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { PostgreSqlContainer } from '@testcontainers/postgresql';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runMigrations } from '../../src/database/migrator.js';
import * as schema from '../../src/database/schema.js';
import { composeImage } from '../support/images.js';
import { createSql } from '../support/schema.js';

const MIGRATIONS = fileURLToPath(new URL('../../migrations', import.meta.url));

/**
 * Hand-written migrations that create what the schema's own SQL needs but cannot declare:
 * extensions and functions used by generated columns and indexes. Run first when building a
 * database from the schema alone.
 */
const PREREQUISITES = ['0008_search_extensions.sql'];

/** Tables whose primary key is not a UUIDv7 `id`, and why. */
const OTHER_PRIMARY_KEYS: Readonly<Record<string, string>> = {
  category_old_slugs: 'one row per former address, keyed by it (#626)',
  product_details: 'one row per product, keyed by product_id (ADR 0033)',
  product_old_slugs: 'one row per former address, keyed by it (#626)',
  product_popularity: 'one row per fabric sold (ADR 0036)',
  product_ratings: 'one row per reviewed product (ADR 0059)',
  search_counts: 'one row per day, language and text, with no time of day (ADR 0035)',
  stock_levels: 'one row per variant, keyed by variant_id',
};

/** Tables without `created_at` and `updated_at`, and why. */
const WITHOUT_TIMESTAMPS: Readonly<Record<string, string>> = {
  search_counts: 'must not tell when a search was made (ADR 0035)',
};

/**
 * Everything the schema declares, as Postgres itself describes it, so two databases built
 * different ways compare equal exactly when they hold the same tables and rules. Column order
 * is left out: a column added by a later migration comes last.
 */
interface DatabaseDescription {
  readonly columns: string[];
  readonly constraints: string[];
  readonly indexes: string[];
  readonly sequences: string[];
}

async function describeDatabase(client: Client): Promise<DatabaseDescription> {
  const rows = async (query: string): Promise<string[]> => {
    const result = await client.query<{ line: string }>(query);
    return result.rows.map((row) => row.line).sort();
  };
  const inPublic = `n.nspname = 'public'`;
  return {
    columns: await rows(`
      SELECT concat_ws(' ', c.relname || '.' || a.attname, format_type(a.atttypid, a.atttypmod),
               CASE WHEN a.attnotnull THEN 'not null' END,
               CASE WHEN a.attidentity <> '' THEN 'identity ' || a.attidentity::text END,
               CASE WHEN a.attgenerated <> '' THEN 'generated' END,
               'default ' || pg_get_expr(d.adbin, d.adrelid)) AS line
      FROM pg_attribute a
      JOIN pg_class c ON c.oid = a.attrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE ${inPublic} AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped`),
    // Checks, keys, foreign keys with their ON DELETE actions, and NOT NULL constraints.
    constraints: await rows(`
      SELECT c.relname || ' ' || k.conname || ' ' || pg_get_constraintdef(k.oid) AS line
      FROM pg_constraint k
      JOIN pg_class c ON c.oid = k.conrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE ${inPublic}`),
    indexes: await rows(`
      SELECT pg_get_indexdef(i.indexrelid) AS line
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE ${inPublic}`),
    sequences: await rows(`
      SELECT c.relname || ' start ' || s.seqstart || ' increment ' || s.seqincrement AS line
      FROM pg_sequence s
      JOIN pg_class c ON c.oid = s.seqrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE ${inPublic}`),
  };
}

describe('the database the migrations build (real Postgres)', () => {
  let container: StartedPostgreSqlContainer;
  let migrated: Client;
  let fromSchema: Client;

  async function freshDatabase(name: string): Promise<Client> {
    const admin = new Client({ connectionString: container.getConnectionUri() });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    const url = new URL(container.getConnectionUri());
    url.pathname = `/${name}`;
    const client = new Client({ connectionString: url.toString() });
    await client.connect();
    return client;
  }

  beforeAll(async () => {
    container = await new PostgreSqlContainer(composeImage('postgres')).start();

    migrated = await freshDatabase('migrated');
    const url = new URL(container.getConnectionUri());
    url.pathname = '/migrated';
    await runMigrations({ databaseUrl: url.toString(), migrationsFolder: MIGRATIONS });

    fromSchema = await freshDatabase('from_schema');
    for (const file of PREREQUISITES) {
      await fromSchema.query(readFileSync(`${MIGRATIONS}/${file}`, 'utf8'));
    }
    for (const statement of await createSql(schema)) await fromSchema.query(statement);
  });

  afterAll(async () => {
    await migrated.end();
    await fromSchema.end();
    await container.stop();
  });

  // The sync test compares schema.ts with drizzle-kit's snapshot only; a hand-edited or badly
  // merged .sql file passes it. This one compares what Postgres actually holds (#113, D1).
  it('matches src/database/schema.ts exactly', async () => {
    const expected = await describeDatabase(fromSchema);
    expect(expected.constraints.length).toBeGreaterThan(100);
    expect(await describeDatabase(migrated)).toEqual(expected);
  });

  it('gives every table created_at and updated_at, set by default', async () => {
    const result = await migrated.query<{ table: string; columns: string[] }>(`
      SELECT c.relname AS table,
             array_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || ' '
                       || a.attnotnull || ' ' || coalesce(pg_get_expr(d.adbin, d.adrelid), '')
                       ORDER BY a.attname) AS columns
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_attribute a
        ON a.attrelid = c.oid AND a.attname IN ('created_at', 'updated_at') AND NOT a.attisdropped
      LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE n.nspname = 'public' AND c.relkind = 'r'
      GROUP BY c.relname`);
    expect(result.rows.length).toBeGreaterThan(10);
    for (const row of result.rows) {
      if (row.table in WITHOUT_TIMESTAMPS) {
        expect(row.columns, row.table).toEqual([null]);
        continue;
      }
      expect(row.columns, row.table).toEqual([
        'created_at timestamp with time zone true now()',
        'updated_at timestamp with time zone true now()',
      ]);
    }
  });

  it('keys every table by a UUIDv7 id, except the ones listed', async () => {
    const result = await migrated.query<{ table: string; key: string }>(`
      SELECT c.relname AS table,
             string_agg(a.attname || ' ' || coalesce(pg_get_expr(d.adbin, d.adrelid), ''), ', ')
               AS key
      FROM pg_constraint k
      JOIN pg_class c ON c.oid = k.conrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = ANY (k.conkey)
      LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE n.nspname = 'public' AND k.contype = 'p'
      GROUP BY c.relname`);
    const others = result.rows.filter((row) => row.key !== 'id uuidv7()');
    expect(others.map((row) => row.table).sort()).toEqual(Object.keys(OTHER_PRIMARY_KEYS).sort());
  });

  it('has an index starting with the columns of every foreign key', async () => {
    const result = await migrated.query<{ name: string }>(`
      SELECT k.conname AS name
      FROM pg_constraint k
      JOIN pg_namespace n ON n.oid = k.connamespace
      WHERE n.nspname = 'public' AND k.contype = 'f'
        AND NOT EXISTS (
          SELECT 1 FROM pg_index i
          WHERE i.indrelid = k.conrelid
            -- A partial index serves the key only when it holds every row that has one (#484).
            AND (i.indpred IS NULL
              OR pg_get_expr(i.indpred, i.indrelid) = format('(%s IS NOT NULL)', (
                SELECT quote_ident(a.attname) FROM pg_attribute a
                WHERE a.attrelid = k.conrelid AND a.attnum = k.conkey[1])))
            AND (i.indkey::int2[])[0:cardinality(k.conkey) - 1] @> k.conkey
            AND (i.indkey::int2[])[0:cardinality(k.conkey) - 1] <@ k.conkey)`);
    expect(result.rows.map((row) => row.name)).toEqual([]);
  });
});
