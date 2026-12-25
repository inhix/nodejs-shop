import { drizzle } from 'drizzle-orm/node-postgres';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Pool, PoolClient } from 'pg';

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
  const db = drizzle({ client: pool, schema, casing: DB_CASING });
  // One per connection, not per transaction: Drizzle prepares the whole schema for each.
  const byClient = new WeakMap<PoolClient, Database>();
  const on = (client: PoolClient): Database => {
    const own = byClient.get(client) ?? drizzle({ client, schema, casing: DB_CASING });
    byClient.set(client, own);
    return own;
  };
  /**
   * Drizzle's own `transaction`, but the connection always goes back to the pool. Drizzle sends
   * `begin` before its `try`, so when that fails (Postgres restarts or fails over) it never
   * releases the connection: the pool is one smaller for good, and closing it hangs (#567).
   */
  db.transaction = async (run, config) => {
    const client = await pool.connect();
    let begun = false;
    try {
      return await on(client).transaction((tx) => {
        begun = true;
        return run(tx);
      }, config);
    } finally {
      // A connection that could not even begin is of no use to the next one: close it.
      client.release(!begun);
    }
  };
  return db;
}
