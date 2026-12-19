import { describe, expect, it, vi } from 'vitest';

import { migrateCommand } from './migrate-command.js';
import { MigrationFailedError, MigrationsAppliedError } from './migrator.js';
import type * as Migrator from './migrator.js';

const runMigrations = vi.hoisted(() => vi.fn());

vi.mock('./migrator.js', async (importOriginal) => ({
  ...(await importOriginal<typeof Migrator>()),
  runMigrations,
}));

async function run(): Promise<{ code: number; log: string }> {
  let log = '';
  const code = await migrateCommand({
    env: { DATABASE_URL: 'postgres://shop:secret@localhost:5432/shop', LOG_LEVEL: 'info' },
    migrationsFolder: 'unused',
    log: { write: (text: string) => (log += text) },
    errors: { write: () => undefined },
  });
  return { code, log };
}

// The real database paths are in test/database/migrate-command.int.spec.ts.
describe('migrateCommand', () => {
  it('does not claim nothing was applied when the failure came after the commit (#120)', async () => {
    runMigrations.mockRejectedValueOnce(new MigrationsAppliedError(new Error('connection lost')));
    const result = await run();
    expect(result.code).toBe(1);
    expect(result.log).toContain('"msg":"Migrations were applied, then the migration step failed"');
    expect(result.log).not.toContain('no changes were applied');
  });

  it('says nothing was applied when it failed before the commit', async () => {
    runMigrations.mockRejectedValueOnce(new Error('relation "categories" already exists'));
    const result = await run();
    expect(result.code).toBe(1);
    expect(result.log).toContain('"msg":"Migration failed; no changes were applied"');
  });

  it('says so when a migration outside a transaction left changes behind', async () => {
    runMigrations.mockRejectedValueOnce(
      new MigrationFailedError('0050_index', 2, true, new Error('deadlock detected')),
    );
    const result = await run();
    expect(result.code).toBe(1);
    expect(result.log).toContain('changes committed before it stay applied');
    expect(result.log).not.toContain('no changes were applied');
  });
});
