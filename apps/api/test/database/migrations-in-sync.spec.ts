import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { generateMigration } from 'drizzle-kit/api';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { readMigrations } from '../../src/database/migrator.js';
import * as schema from '../../src/database/schema.js';
import type { Snapshot } from '../support/schema.js';
import { parseSnapshot, snapshotOf } from '../support/schema.js';

const META = new URL('../../migrations/meta/', import.meta.url);

const journalSchema = z.object({
  entries: z.array(z.object({ idx: z.number().int(), tag: z.string() })).min(1),
});

function lastSnapshot(): Snapshot {
  const journal = journalSchema.parse(
    JSON.parse(readFileSync(new URL('_journal.json', META), 'utf8')),
  );
  const last = journal.entries[journal.entries.length - 1];
  if (last === undefined) throw new Error('The migration journal has no entries');
  const file = new URL(`${String(last.idx).padStart(4, '0')}_snapshot.json`, META);
  return parseSnapshot(JSON.parse(readFileSync(file, 'utf8')));
}

// Fails when a schema change was made without `pnpm db:generate`, or the generated migration
// was not committed. Runs in `pnpm test`, so CI enforces it.
describe('committed migrations', () => {
  it('match the schema in src/database/schema.ts', async () => {
    const committed = lastSnapshot();
    const pending = await generateMigration(committed, snapshotOf(schema, committed.id));
    expect(pending, 'Run `pnpm db:generate` and commit the migration').toEqual([]);
  });

  // Drizzle skips a migration dated before the newest applied one; the deploy step refuses it,
  // but this catches it in the PR that merged it (#113, D2).
  it('are dated in journal order, so none can be skipped', () => {
    const dates = readMigrations(fileURLToPath(new URL('..', META))).map(
      (migration) => migration.when,
    );
    expect(dates.length).toBeGreaterThan(1);
    expect(dates, 'Give the newest migration a later `when` in meta/_journal.json').toEqual(
      [...new Set(dates)].sort((a, b) => a - b),
    );
  });
});
