/**
 * Deploy step: `node dist/database/migrate.js`. Never imported by the app; migrations do not
 * run on startup. Exits 0 when the database is up to date, 1 otherwise.
 */
import { fileURLToPath } from 'node:url';

import { migrateCommand } from './migrate-command.js';

// dist/database/migrate.js -> apps/api/migrations locally, /app/migrations in the image.
const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../migrations', import.meta.url));

process.exitCode = await migrateCommand({
  env: process.env,
  migrationsFolder: MIGRATIONS_FOLDER,
  log: process.stdout,
  errors: process.stderr,
});
