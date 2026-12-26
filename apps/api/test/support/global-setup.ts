import { fileURLToPath } from 'node:url';

import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Client } from 'pg';
import type { TestProject } from 'vitest/node';

import { runMigrations } from '../../src/database/migrator.js';
import { composeImage } from './images.js';
import { createAppUser } from './postgres.js';

const MIGRATIONS = fileURLToPath(new URL('../../migrations', import.meta.url));

/** The database every committed migration is applied to once; test files clone it. */
const TEMPLATE = 'shop_migrated_template';

/** What `createTestDatabase` needs to clone the template (see support/postgres.ts). */
export interface SharedPostgres {
  /** Superuser URL of the maintenance database, for CREATE and DROP DATABASE. */
  readonly adminUrl: string;
  readonly template: string;
}

declare module 'vitest' {
  export interface ProvidedContext {
    sharedPostgres: SharedPostgres;
  }
}

/**
 * Starts one Postgres for the whole integration run and migrates a template database once.
 * Each test file then gets its own fresh copy with `CREATE DATABASE ... TEMPLATE`, which takes
 * milliseconds, instead of starting a container and migrating it per file.
 */
export async function setup(project: TestProject): Promise<() => Promise<void>> {
  const container = await new PostgreSqlContainer(composeImage('postgres'))
    // Every test file runs its own pools against this one server, in parallel.
    // Durability is pointless for a throwaway test database; skipping fsync saves disk waits.
    .withCommand(['postgres', '-c', 'max_connections=500', '-c', 'fsync=off'])
    .start();
  try {
    const admin = new URL(container.getConnectionUri());
    admin.pathname = '/postgres';
    const adminUrl = admin.toString();

    await query(adminUrl, `CREATE DATABASE ${TEMPLATE}`);
    const template = new URL(adminUrl);
    template.pathname = `/${TEMPLATE}`;
    // The migrator closes its connection when done: a template must have none while cloned.
    await runMigrations({ databaseUrl: template.toString(), migrationsFolder: MIGRATIONS });
    await createAppUser(template.toString());
    // From now on nobody can connect to the template by mistake and block the clones.
    await query(
      adminUrl,
      `ALTER DATABASE ${TEMPLATE} WITH IS_TEMPLATE true ALLOW_CONNECTIONS false`,
    );

    project.provide('sharedPostgres', { adminUrl, template: TEMPLATE });
  } catch (error) {
    await container.stop();
    throw error;
  }
  return async () => {
    await container.stop();
  };
}

async function query(url: string, sql: string): Promise<void> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}
