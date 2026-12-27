import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { CHECKS, missingChecks, readRelease } from './prepare-release.mjs';
import {
  nextVersion,
  parseChange,
  reasonsAgainstGoingBack,
  releaseNotes,
  settingNames,
  unsafeStatements,
} from './release-notes.mjs';

const ROOT = join(import.meta.dirname, '..');
const FEATURE = parseChange('feat(cart): keep the cart (#1)');
const FIX = parseChange('fix(cart): count twice (#2)');
const TOOL = parseChange('feat(infra): a new bucket (#3)');

/** @param {string} sql */
const unsafe = (sql) =>
  unsafeStatements([{ name: '0001_x.sql', sql }]).map(({ statement }) => statement);

await test('a feature raises the middle number, everything else the last one', () => {
  assert.equal(nextVersion('v1.4.2', 'auto', [FIX, FEATURE]), 'v1.5.0');
  assert.equal(nextVersion('v1.4.2', 'auto', [FIX]), 'v1.4.3');
  assert.equal(nextVersion('v1.4.2', 'auto', [TOOL]), 'v1.4.3');
  assert.equal(nextVersion('v1.9.9', 'minor', [FIX]), 'v1.10.0');
  assert.equal(nextVersion('v0.7.3', 'major', [FIX]), 'v1.0.0');
  assert.equal(nextVersion(undefined, 'auto', [FEATURE]), 'v0.1.0');
  assert.equal(nextVersion(undefined, 'major', [FEATURE]), 'v1.0.0');
});

await test('finds settings, also those only shown as a comment', () => {
  const file = '# Text with FOO=bar in it\nA=1\n# B=2\n# C_D=\n#E=5\n';
  assert.deepEqual(settingNames(file), ['A', 'B', 'C_D']);
});

await test('harmless database changes', () => {
  for (const sql of [
    'CREATE TABLE "a" (\n\t"id" uuid PRIMARY KEY NOT NULL\n);',
    'ALTER TABLE "old" ADD COLUMN "note" text;',
    'ALTER TABLE "old" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;',
    'CREATE INDEX "i" ON "old" USING btree ("x");',
    'CREATE TABLE "a" ("id" uuid);--> statement-breakpoint\nCREATE UNIQUE INDEX "u" ON "a" USING btree ("id");',
    'CREATE TABLE "a" ("b" uuid);\nALTER TABLE "a" ADD CONSTRAINT "f" FOREIGN KEY ("b") REFERENCES "public"."old"("id") ON DELETE restrict;',
    'ALTER TABLE "old" ADD COLUMN "by" uuid;\nALTER TABLE "old" ADD CONSTRAINT "f" FOREIGN KEY ("by") REFERENCES "public"."users"("id");',
    'ALTER TABLE "old" ADD COLUMN "n" int;\nALTER TABLE "old" ADD CONSTRAINT "c" CHECK ("old"."n" > 0);',
    '-- DROP TABLE "old"; only a comment\n',
  ]) {
    assert.deepEqual(unsafe(sql), [], sql);
  }
});

await test('database changes the version before may not survive', () => {
  for (const sql of [
    'DROP TABLE "old"',
    'ALTER TABLE "old" DROP COLUMN "x"',
    'ALTER TABLE "old" RENAME COLUMN "x" TO "y"',
    'ALTER TABLE "old" ALTER COLUMN "x" SET NOT NULL',
    'ALTER TABLE "old" ALTER COLUMN "x" SET DATA TYPE text',
    'ALTER TABLE "old" ADD COLUMN "x" text NOT NULL',
    'ALTER TABLE "old" ADD COLUMN "x" text UNIQUE',
    'ALTER TABLE "old" ADD COLUMN "x" text, DROP COLUMN "y"',
    'ALTER TABLE "old" ADD CONSTRAINT "c" CHECK ("old"."x" > 0)',
    'ALTER TABLE "old" ADD CONSTRAINT "c" UNIQUE("x")',
    'ALTER TABLE "old" ADD CONSTRAINT "f" FOREIGN KEY ("x") REFERENCES "public"."users"("id")',
    'ALTER TABLE "old" DROP CONSTRAINT "c"',
    'CREATE UNIQUE INDEX "u" ON "old" USING btree ("x")',
    'DROP INDEX "i"',
    'UPDATE "old" SET "x" = 1',
    'DELETE FROM "old"',
    'SOMETHING nobody thought of',
  ]) {
    assert.deepEqual(unsafe(`${sql};`), [sql]);
  }
  // A rule that joins a new column with an old one can refuse what the older version writes.
  const mixed =
    'ALTER TABLE "old" ADD CONSTRAINT "c" CHECK ("old"."n" IS NOT NULL OR "old"."x" > 0)';
  assert.deepEqual(unsafe(`ALTER TABLE "old" ADD COLUMN "n" int;\n${mixed};`), [mixed]);
  // A new table under an old name.
  const renamed = 'ALTER TABLE "a" RENAME TO "old"';
  assert.deepEqual(unsafe(`CREATE TABLE "a" ("id" uuid);\n${renamed};`), [renamed]);
});

await test('reads the real migrations as intended', () => {
  const dir = join(ROOT, 'apps/api/migrations');
  /** @param {string} start */
  const flagged = (start) => {
    const name = readdirSync(dir).find((file) => file.startsWith(start)) ?? '';
    return unsafeStatements([{ name, sql: readFileSync(join(dir, name), 'utf8') }]).length;
  };
  assert.equal(flagged('0077_'), 0); // a new table
  assert.equal(flagged('0076_'), 0); // new optional columns with rules of their own
  assert.ok(flagged('0070_') > 0); // drops columns
  assert.ok(flagged('0072_') > 0); // replaces a rule
});

await test('every reason against going back is named', () => {
  assert.deepEqual(
    reasonsAgainstGoingBack({
      changes: [FEATURE, parseChange('feat(orders)!: a new payload (#4)')],
      migrations: [{ name: '0001_x.sql', sql: 'DROP TABLE "old";' }],
      changedMigrations: ['0000_y.sql'],
      newEvents: ['order.moved'],
    }),
    [
      'Marked as unsafe by its author: a new payload (#4)',
      '`0001_x.sql`: `DROP TABLE "old"`',
      '`0000_y.sql` was changed after an earlier release',
      'New event `order.moved`: the older worker would lose it',
    ],
  );
});

await test('a commit is ready only when each check passed', () => {
  const passed = CHECKS.map((name) => ({ name, conclusion: 'success' }));
  assert.deepEqual(missingChecks(passed), []);
  assert.deepEqual(missingChecks(passed.slice(1)), ['verify: has not run']);
  assert.deepEqual(missingChecks([...passed, { name: 'e2e', conclusion: 'failure' }]), [
    'e2e: failure',
  ]);
  assert.deepEqual(missingChecks([...passed.slice(1), { name: 'verify', conclusion: null }]), [
    'verify: still running',
  ]);
});

/** A small repository with the files a release reads. */
function repository() {
  const root = mkdtempSync(join(tmpdir(), 'release-'));
  /** @param {string[]} args */
  const git = (...args) =>
    execFileSync(
      'git',
      [
        ...['-c', 'user.name=Test', '-c', 'user.email=test@shop.example'],
        ...['-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args],
      ],
      { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim();
  git('init', '--initial-branch=main');
  mkdirSync(join(root, 'apps/api/migrations'), { recursive: true });
  mkdirSync(join(root, 'apps/api/src/orders'), { recursive: true });
  /**
   * @param {string} subject
   * @param {Record<string, string>} files
   */
  const commit = (subject, files) => {
    for (const [path, content] of Object.entries(files)) writeFileSync(join(root, path), content);
    git('add', '--all');
    git('commit', '--message', subject);
  };
  return { root, git, commit };
}

const EVENTS = 'apps/api/src/orders/orders.events.ts';

await test('reads a release from git: only what is new since the last version', () => {
  const { root, git, commit } = repository();
  commit('feat(orders): begin (#1)', {
    '.env.example': 'A=1\nOLD=1\n',
    'apps/api/migrations/0000_a.sql': 'CREATE TABLE "old" ("id" uuid);',
    [EVENTS]: "defineEvent('order.placed', s);",
  });
  const first = readRelease(root, 'HEAD', 'auto', 'owner/shop');
  assert.equal(first.version, 'v0.1.0');
  assert.match(releaseNotes(first), /^The first release/);

  git('tag', 'v0.9.0');
  commit('fix(orders): more (#2)', { 'x.txt': 'x' });
  git('tag', 'v0.10.0');
  git('tag', 'z-photos'); // not a version, and first in the list
  assert.throws(() => readRelease(root, 'HEAD', 'auto', 'owner/shop'), /Nothing has changed/);

  commit('feat(orders): tell @someone (#3)', {
    '.env.example': 'A=1\n# NEW=1\n',
    'apps/api/migrations/0001_b.sql': 'ALTER TABLE "old" DROP COLUMN "x";',
    [EVENTS]: "defineEvent('order.placed', s);\ndefineEvent(\n  'order.moved', s);",
  });
  commit('docs(docs): words (#4)', { 'x.txt': 'y' });
  const release = readRelease(root, 'HEAD', 'auto', 'owner/shop');
  assert.equal(release.previous, 'v0.10.0');
  assert.equal(
    releaseNotes(release),
    [
      '## Before you update',
      '**Going back to v0.10.0 is not safe.** If something is wrong, it needs a new release.',
      '- `0001_b.sql`: `ALTER TABLE "old" DROP COLUMN "x"`\n- New event `order.moved`: the older worker would lose it',
      '**New settings:** `NEW` (see `.env.example`).',
      '**Settings no longer used:** `OLD`.',
      '**Database changes:** `0001_b.sql`.',
      '## New',
      '- **orders:** tell @\u200Bsomeone (#3)',
      '## Other',
      '1 change to tests, documents, tools and libraries.',
      '[All changes](https://github.com/owner/shop/compare/v0.10.0...v0.11.0)',
    ].join('\n\n'),
  );
});

await test('says when going back is safe, and notices an edited migration', () => {
  const { root, git, commit } = repository();
  commit('feat(orders): begin (#1)', {
    '.env.example': 'A=1\n',
    'apps/api/migrations/0000_a.sql': 'CREATE TABLE "old" ("id" uuid);',
  });
  git('tag', 'v1.0.0');
  commit('fix(orders): safe (#2)', {
    'apps/api/migrations/0001_b.sql': 'ALTER TABLE "old" ADD COLUMN "x" text;',
  });
  const release = readRelease(root, 'HEAD', 'auto', 'owner/shop');
  assert.equal(release.version, 'v1.0.1');
  assert.match(releaseNotes(release), /Going back to v1\.0\.0 is safe/);

  commit('fix(orders): rewrite history (#3)', {
    'apps/api/migrations/0000_a.sql': 'CREATE TABLE "old" ("id" text);',
  });
  const edited = readRelease(root, 'HEAD', 'auto', 'owner/shop');
  assert.deepEqual(edited.changedMigrations, ['0000_a.sql']);
  assert.match(releaseNotes(edited), /is not safe/);
});
