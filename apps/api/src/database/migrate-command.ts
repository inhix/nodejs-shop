import { pino } from 'pino';
import type { DestinationStream } from 'pino';

import { ConfigValidationError, parseMigrationConfig } from '../config/config.js';
import { serializeError } from '../logging/error-serializer.js';
import { MigrationFailedError, MigrationsAppliedError, runMigrations } from './migrator.js';

export interface MigrateCommandOptions {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly migrationsFolder: string;
  /** Where the JSON log goes (stdout in the deploy step). */
  readonly log: DestinationStream;
  /** Where a config error goes, before there is a logger (stderr in the deploy step). */
  readonly errors: { write(text: string): unknown };
}

/**
 * The deploy step's work, separate from `migrate.ts` so tests can run it (#113, D7).
 * Returns the exit code: 0 when the database is up to date, 1 otherwise.
 */
export async function migrateCommand(options: MigrateCommandOptions): Promise<number> {
  let config;
  try {
    config = parseMigrationConfig(options.env);
  } catch (error) {
    if (!(error instanceof ConfigValidationError)) throw error;
    options.errors.write(`${error.message}\n`);
    return 1;
  }

  // The connection string is never logged: it contains the password.
  const logger = pino(
    {
      level: config.LOG_LEVEL,
      base: { service: 'shop-migrate' },
      serializers: { err: serializeError },
    },
    options.log,
  );
  try {
    const result = await runMigrations({
      databaseUrl: config.DATABASE_URL,
      migrationsFolder: options.migrationsFolder,
    });
    logger.info(result, 'Database is up to date');
    return 0;
  } catch (error) {
    // Migrations run in one transaction, so a failure before the commit applies nothing, unless
    // a migration outside a transaction split the run (NO_TRANSACTION_MARKER).
    const message =
      error instanceof MigrationsAppliedError
        ? 'Migrations were applied, then the migration step failed'
        : error instanceof MigrationFailedError && error.changedSomething
          ? 'Migration failed; changes committed before it stay applied. Fix it and run again'
          : 'Migration failed; no changes were applied';
    logger.error({ err: error }, message);
    return 1;
  }
}
