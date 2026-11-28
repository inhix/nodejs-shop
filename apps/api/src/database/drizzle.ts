import { drizzle } from 'drizzle-orm/node-postgres';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';

import { DB_CASING } from './casing.js';
import * as schema from './schema.js';

export type Schema = typeof schema;

/** The Drizzle client for the whole app. */
export type Database = NodePgDatabase<Schema>;

/** A transaction started with `db.transaction(...)`. */
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

/**
 * What a module's exported service accepts when it must join the caller's transaction,
 * for example checkout creating an order and reserving stock together.
 */
export type DbExecutor = Database | Transaction;

export function createDatabase(pool: Pool): Database {
  return drizzle({ client: pool, schema, casing: DB_CASING });
}
