import { fileURLToPath } from 'node:url';

import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

import { DB_CASING } from '../../src/database/casing.js';
import { runMigrations } from '../../src/database/migrator.js';
import * as schema from '../../src/database/schema.js';
import { composeImage } from './images.js';

const MIGRATIONS = fileURLToPath(new URL('../../migrations', import.meta.url));

export const CHECK_VIOLATION = '23514';
export const UNIQUE_VIOLATION = '23505';
export const FOREIGN_KEY_VIOLATION = '23503';
/** `ON DELETE RESTRICT` reports its own SQLSTATE, not the generic foreign key one. */
export const RESTRICT_VIOLATION = '23001';

export interface MigratedDatabase {
  readonly db: NodePgDatabase<typeof schema>;
  readonly pool: Pool;
  readonly url: string;
  stop(): Promise<void>;
}

/** Postgres from docker-compose.yml's image, with every committed migration applied. */
export async function startMigratedDatabase(): Promise<MigratedDatabase> {
  const container = await new PostgreSqlContainer(composeImage('postgres')).start();
  const url = container.getConnectionUri();
  await runMigrations({ databaseUrl: url, migrationsFolder: MIGRATIONS });
  const pool = new Pool({ connectionString: url });
  // An idle connection the server drops (e.g. FATAL 57P01 while the container shuts down) is
  // reported here. Without a listener it becomes an unhandled error that fails the run. A
  // failing query still rejects its own promise, so nothing a test checks is hidden.
  pool.on('error', () => undefined);
  return {
    db: drizzle({ client: pool, schema, casing: DB_CASING }),
    pool,
    url,
    async stop() {
      await pool.end();
      await container.stop();
    },
  };
}

export interface PgError {
  readonly code: string;
  readonly constraint: string;
}

/** The SQLSTATE and constraint of a Postgres error, or undefined for any other error. */
export function pgError(error: unknown): PgError | undefined {
  // Drizzle wraps the driver's error; plain `pg` queries throw it directly.
  const cause: unknown = error instanceof Error && error.cause !== undefined ? error.cause : error;
  if (cause !== null && typeof cause === 'object' && 'code' in cause && 'constraint' in cause) {
    return { code: String(cause.code), constraint: String(cause.constraint) };
  }
  return undefined;
}

/** The Postgres error behind a rejected query: its SQLSTATE and constraint name. */
export async function rejection(query: PromiseLike<unknown>): Promise<PgError> {
  try {
    await query;
  } catch (error) {
    const pg = pgError(error);
    if (pg !== undefined) return pg;
    throw error;
  }
  throw new Error('Expected Postgres to reject the query');
}
