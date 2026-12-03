import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { PostgreSqlContainer } from '@testcontainers/postgresql';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { migrateCommand } from '../../src/database/migrate-command.js';
import { composeImage } from '../support/images.js';

const MIGRATIONS = fileURLToPath(new URL('../../migrations', import.meta.url));

/** What the deploy step printed, and the exit code it would end with. */
interface Run {
  readonly code: number;
  readonly log: string;
  readonly errors: string;
}

async function run(env: Record<string, string>): Promise<Run> {
  let log = '';
  let errors = '';
  const code = await migrateCommand({
    env,
    migrationsFolder: MIGRATIONS,
    log: { write: (text: string) => (log += text) },
    errors: { write: (text: string) => (errors += text) },
  });
  return { code, log, errors };
}

// The deploy step: a wrong exit code would report success against an old schema, and the
// connection string holds the password (#113, D7).
describe('migrate command (real Postgres)', () => {
  let container: StartedPostgreSqlContainer;
  let databases = 0;
  // Long and random, so finding it in the output cannot be a coincidence. Not a secret: it is
  // generated on every run for a role in a throwaway test container. Marked for GitGuardian,
  // which flags it as a generic password (false positive on #115).
  const password = `pw-${randomBytes(12).toString('hex')}`; // ggignore

  /** An empty database owned by a role with `password`, and its connection string. */
  async function freshDatabase(): Promise<{ url: string; admin: Client }> {
    databases += 1;
    const name = `deploy_${String(databases)}`;
    const admin = new Client({ connectionString: container.getConnectionUri() });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${name} OWNER deployer`);
    const url = new URL(container.getConnectionUri());
    url.username = 'deployer';
    url.password = password;
    url.pathname = `/${name}`;
    return { url: url.toString(), admin };
  }

  beforeAll(async () => {
    container = await new PostgreSqlContainer(composeImage('postgres')).start();
    const admin = new Client({ connectionString: container.getConnectionUri() });
    await admin.connect();
    await admin.query(`CREATE ROLE deployer LOGIN PASSWORD '${password}'`);
    await admin.end();
  });

  afterAll(async () => {
    await container.stop();
  });

  it('exits 0 once the database is up to date, without logging the password', async () => {
    const { url, admin } = await freshDatabase();
    await admin.end();
    const result = await run({ DATABASE_URL: url, LOG_LEVEL: 'info' });
    expect(result.code).toBe(0);
    expect(result.log).toContain('"msg":"Database is up to date"');
    expect(result.log).not.toContain(password);
    expect(result.errors).toBe('');
  });

  it('exits 1 when a migration fails, without logging the password', async () => {
    const { url, admin } = await freshDatabase();
    await admin.end();
    // The second migration creates this table, so it fails, and the first is rolled back.
    const owned = new Client({ connectionString: url });
    await owned.connect();
    await owned.query('CREATE TABLE categories (id int)');
    await owned.end();

    const result = await run({ DATABASE_URL: url, LOG_LEVEL: 'info' });
    expect(result.code).toBe(1);
    expect(result.log).toContain('"msg":"Migration failed; no changes were applied"');
    expect(result.log).toContain('relation \\"categories\\" already exists');
    expect(result.log).not.toContain(password);
  });

  it('exits 1 on invalid config, naming the variable but not its value', async () => {
    const result = await run({ DATABASE_URL: `mysql://deployer:${password}@localhost/shop` });
    expect(result.code).toBe(1);
    expect(result.errors).toContain('DATABASE_URL');
    expect(result.errors).not.toContain(password);
    expect(result.log).toBe('');
  });
});
