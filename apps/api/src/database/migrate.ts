/**
 * Deploy step: `node dist/database/migrate.js`. Never imported by the app; migrations do not
 * run on startup. Exits 0 when the database is up to date, 1 otherwise.
 */
import { fileURLToPath } from 'node:url';

import { pino } from 'pino';

import { ConfigValidationError, parseMigrationConfig } from '../config/config.js';
import { serializeError } from '../logging/error-serializer.js';
import { runMigrations } from './migrator.js';

// dist/database/migrate.js -> apps/api/migrations locally, /app/migrations in the image.
const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../migrations', import.meta.url));

async function main(): Promise<number> {
  let config;
  try {
    config = parseMigrationConfig(process.env);
  } catch (error) {
    if (!(error instanceof ConfigValidationError)) throw error;
    process.stderr.write(`${error.message}\n`);
    return 1;
  }

  // The connection string is never logged: it contains the password.
  const logger = pino({
    level: config.LOG_LEVEL,
    base: { service: 'shop-migrate' },
    serializers: { err: serializeError },
  });
  try {
    const result = await runMigrations({
      databaseUrl: config.DATABASE_URL,
      migrationsFolder: MIGRATIONS_FOLDER,
    });
    logger.info(result, 'Database is up to date');
    return 0;
  } catch (error) {
    logger.error({ err: error }, 'Migration failed; no changes were applied');
    return 1;
  }
}

process.exitCode = await main();
