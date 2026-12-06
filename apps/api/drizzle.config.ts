import { defineConfig } from 'drizzle-kit';

import { DB_CASING } from './src/database/casing.js';
import { MIGRATIONS_SCHEMA, MIGRATIONS_TABLE } from './src/database/migrator.js';

// drizzle-kit only generates migrations here; they are applied by `node dist/database/migrate.js`.
// `drizzle-kit push` and `drizzle-kit migrate` are not used (ADR 0005).
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/database/schema.ts',
  out: './migrations',
  casing: DB_CASING,
  migrations: { schema: MIGRATIONS_SCHEMA, table: MIGRATIONS_TABLE },
  strict: true,
  verbose: true,
});
