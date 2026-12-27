import { fileURLToPath } from 'node:url';

import { PostgreSqlContainer } from '@testcontainers/postgresql';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Client, Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { APPEND_ONLY_TABLES } from '../../src/database/app-user.js';
import { createDatabase } from '../../src/database/drizzle.js';
import { runMigrations } from '../../src/database/migrator.js';
import { setupAppUserCommand } from '../../src/database/setup-app-user-command.js';
import { fakeIo } from '../support/command-io.js';
import { composeImage } from '../support/images.js';

const MIGRATIONS = fileURLToPath(new URL('../../migrations', import.meta.url));
const DENIED = '42501';
const OWNER_PASSWORD = 'owner-password-of-tests';
const PASSWORD = 'first-password-of-the-app';

/**
 * As on RDS: the owner of the tables is no superuser, only allowed to create roles. A server of
 * its own, because roles belong to the whole server.
 */
describe('setup-app-user (real Postgres)', () => {
  let container: StartedPostgreSqlContainer;
  let owner: Pool;

  beforeAll(async () => {
    container = await new PostgreSqlContainer(composeImage('postgres')).start();
    const superuser = container.getConnectionUri();
    await run(superuser, `CREATE ROLE shop_owner LOGIN CREATEROLE PASSWORD '${OWNER_PASSWORD}'`);
    await run(superuser, 'CREATE DATABASE shop OWNER shop_owner');
    owner = new Pool({ connectionString: urlOf('shop_owner', OWNER_PASSWORD) });
  });

  afterAll(async () => {
    await owner.end();
    await container.stop();
  });

  function urlOf(user: string, password: string): string {
    const url = new URL(container.getConnectionUri());
    url.username = user;
    url.password = password;
    url.pathname = '/shop';
    return url.toString();
  }

  async function run(url: string, statement: string) {
    const client = new Client({ connectionString: url });
    await client.connect();
    try {
      return await client.query<Record<string, unknown>>(statement);
    } finally {
      await client.end();
    }
  }

  async function setUp(url: string | undefined) {
    const { io, out, errors } = fakeIo({ interactive: false });
    const code = await setupAppUserCommand([], io, createDatabase(owner), url);
    return { code, out, errors };
  }

  const asApp = (statement: string, password = PASSWORD) =>
    run(urlOf('shop_app', password), statement);

  it('asks for the migrations first', async () => {
    const result = await setUp(urlOf('shop_app', PASSWORD));
    expect(result).toMatchObject({ code: 1, errors: ['Run the migrations first'] });
  });

  describe('after the migrations', () => {
    beforeAll(async () => {
      await runMigrations({
        databaseUrl: urlOf('shop_owner', OWNER_PASSWORD),
        migrationsFolder: MIGRATIONS,
      });
      expect((await setUp(urlOf('shop_app', PASSWORD))).code).toBe(0);
    });

    it('lets the user read and change rows', async () => {
      await asApp(`INSERT INTO hidden_searches (query) VALUES ('test')`);
      await asApp(`UPDATE hidden_searches SET query = 'other'`);
      expect((await asApp('SELECT query FROM hidden_searches')).rows).toEqual([{ query: 'other' }]);
      await asApp('DELETE FROM hidden_searches');
    });

    it.each([
      'CREATE TABLE mine (id int)',
      'DROP TABLE hidden_searches',
      'TRUNCATE hidden_searches',
      'ALTER TABLE audit_log DISABLE TRIGGER ALL',
      'CREATE ROLE other',
      'SET ROLE shop_owner',
      'SELECT * FROM drizzle.__drizzle_migrations',
    ])('refuses %s', async (statement) => {
      await expect(asApp(statement)).rejects.toMatchObject({ code: DENIED });
    });

    it('knows every append-only table, and refuses to change or remove their rows', async () => {
      const { rows } = await owner.query<{ table: string }>(
        `SELECT tgrelid::regclass::text AS "table" FROM pg_trigger
         WHERE tgname LIKE '%_append_only' ORDER BY 1`,
      );
      expect(rows.map(({ table }) => table)).toEqual([...APPEND_ONLY_TABLES]);
      for (const table of APPEND_ONLY_TABLES) {
        for (const statement of [`DELETE FROM ${table}`, `UPDATE ${table} SET id = id`]) {
          // The missing right, not the trigger, which uses the same code.
          await expect(asApp(statement)).rejects.toMatchObject({
            code: DENIED,
            message: `permission denied for table ${table}`,
          });
        }
      }
    });

    it('gives the same rights on a table a later migration adds', async () => {
      await owner.query('CREATE TABLE later (id int GENERATED ALWAYS AS IDENTITY, note text)');
      await asApp(`INSERT INTO later (note) VALUES ('works')`);
      await expect(asApp('DROP TABLE later')).rejects.toMatchObject({ code: DENIED });
    });

    it('changes the password when run again', async () => {
      const next = 'second-password-of-the-app';
      expect((await setUp(urlOf('shop_app', next))).code).toBe(0);
      await expect(asApp('SELECT 1')).rejects.toMatchObject({ code: '28P01' });
      await asApp('SELECT 1', next);
      expect((await setUp(urlOf('shop_app', PASSWORD))).code).toBe(0);
    });

    it('refuses the owner itself, and a user with more rights', async () => {
      const same = await setUp(urlOf('shop_owner', OWNER_PASSWORD));
      expect(same.code).toBe(1);
      expect(same.errors[0]).toMatch(/must be two users/);

      await owner.query('CREATE ROLE strong CREATEROLE');
      await owner.query('CREATE ROLE member');
      await owner.query('GRANT shop_app TO member');
      for (const name of ['strong', 'member']) {
        const result = await setUp(urlOf(name, PASSWORD));
        expect(result.code).toBe(1);
        expect(result.errors[0]).toMatch(/more rights than the API needs/);
        // Nothing was kept: it still cannot log in.
        await expect(run(urlOf(name, PASSWORD), 'SELECT 1')).rejects.toThrow();
      }
    });

    it.each([
      ['a short password', () => urlOf('shop_app', 'too-short'), 1],
      ['a password that is not ASCII', () => urlOf('shop_app', 'пароль-пароль-пароль'), 1],
      ['no address', () => undefined, 2],
      ['no password', () => urlOf('shop_app', ''), 2],
      ['another kind of address', () => 'https://shop_app:secret-secret-secret@db', 2],
    ])('refuses %s without printing it', async (_name, url, code) => {
      const result = await setUp(url());
      expect(result.code).toBe(code);
      expect(result.errors.join('')).not.toMatch(/too-short|secret-secret|пароль|%D0/);
      await asApp('SELECT 1');
    });
  });
});
