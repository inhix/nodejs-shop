// Prepares a release of the newest commit on `main` as a draft on GitHub (docs/runbooks/release.md).
// Run by .github/workflows/release.yml. `pnpm release:notes` only prints the notes, locally.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { isVersion, nextVersion, parseChange, releaseNotes } from './release-notes.mjs';

const ROOT = join(import.meta.dirname, '..');
const MIGRATIONS = 'apps/api/migrations';
const EVENTS = 'apps/api/src';

/** What must have passed on the commit itself. The other required checks run on PRs only. */
export const CHECKS = [
  'verify',
  'docker-build',
  'e2e',
  'e2e-admin',
  'terraform',
  'codeql (javascript-typescript)',
  'codeql (actions)',
];

/**
 * @typedef {{ name: string, conclusion: string | null }} CheckRun
 * @typedef {import('./release-notes.mjs').Bump} Bump
 */

/**
 * Every check that did not pass on the commit, with what it says instead.
 * @param {readonly CheckRun[]} runs
 * @returns {string[]}
 */
export function missingChecks(runs) {
  return CHECKS.flatMap((name) => {
    const own = runs.filter((run) => run.name === name);
    if (own.length === 0) return [`${name}: has not run`];
    const bad = own.find((run) => run.conclusion !== 'success');
    return bad === undefined ? [] : [`${name}: ${bad.conclusion ?? 'still running'}`];
  });
}

/**
 * Everything the notes need, read from git.
 * @param {string} root
 * @param {string} commit
 * @param {Bump} bump
 * @param {string} repository owner/name
 */
export function readRelease(root, commit, bump, repository) {
  /** @param {string[]} args */
  const git = (...args) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  /** @param {string} text */
  const lines = (text) => text.split('\n').filter((line) => line !== '');

  const previous = lines(git('tag', '--merged', commit, '--sort=-version:refname')).find(isVersion);
  const range = previous === undefined ? commit : `${previous}..${commit}`;
  const changes = lines(git('log', '--first-parent', '--format=%s', range)).map(parseChange);
  if (changes.length === 0)
    throw new Error(`Nothing has changed since ${previous ?? 'the start'}.`);

  const files =
    previous === undefined
      ? lines(git('ls-tree', '-r', '--name-only', commit, '--', MIGRATIONS)).map((path) => [
          'A',
          path,
        ])
      : lines(git('diff', '--no-renames', '--name-status', previous, commit, '--', MIGRATIONS)).map(
          (line) => line.split('\t'),
        );
  const sqlFiles = files.flatMap(([status, path]) =>
    path?.endsWith('.sql') === true ? [{ status, path, name: path.split('/').at(-1) ?? path }] : [],
  );

  /** @param {string} ref */
  const eventsAt = (ref) => {
    const sources = lines(git('ls-tree', '-r', '--name-only', ref, '--', EVENTS)).filter((path) =>
      path.endsWith('.events.ts'),
    );
    return sources.flatMap((path) =>
      [...git('show', `${ref}:${path}`).matchAll(/defineEvent\(\s*'([^']+)'/g)].map(
        (match) => match[1] ?? '',
      ),
    );
  };
  const eventsBefore = previous === undefined ? [] : eventsAt(previous);

  const version = nextVersion(previous, bump, changes);
  const url = `https://github.com/${repository}`;
  return {
    version,
    previous,
    changes,
    settingsBefore: previous === undefined ? '' : git('show', `${previous}:.env.example`),
    settingsNow: git('show', `${commit}:.env.example`),
    migrations: sqlFiles
      .filter(({ status }) => status === 'A')
      .map(({ path, name }) => ({ name, sql: git('show', `${commit}:${path}`) })),
    changedMigrations: sqlFiles.filter(({ status }) => status !== 'A').map(({ name }) => name),
    newEvents: eventsAt(commit).filter((type) => !eventsBefore.includes(type)),
    compareUrl:
      previous === undefined
        ? `${url}/commits/${commit}`
        : `${url}/compare/${previous}...${version}`,
  };
}

/** @param {string[]} args */
function gh(...args) {
  return execFileSync('gh', args, { cwd: ROOT, encoding: 'utf8' });
}

/** @param {string | undefined} value @returns {Bump} */
function bumpOf(value) {
  if (value === undefined || value === '') return 'auto';
  if (value === 'auto' || value === 'patch' || value === 'minor' || value === 'major') return value;
  throw new Error(`BUMP must be auto, patch, minor or major, not "${value}".`);
}

function main() {
  const print = process.argv.includes('--print');
  const repository = process.env.GITHUB_REPOSITORY ?? 'owner/name';
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  const release = readRelease(ROOT, commit, bumpOf(process.env.BUMP), repository);
  const notes = releaseNotes(release);
  if (print) {
    process.stdout.write(`# ${release.version}\n\n${notes}\n`);
    return;
  }

  if (process.env.GITHUB_REF !== 'refs/heads/main') throw new Error('Releases are made from main.');
  const runs = gh(
    ...['api', '--paginate', `repos/${repository}/commits/${commit}/check-runs?per_page=100`],
    ...['--jq', '.check_runs[] | [.name, .conclusion // ""] | @tsv'],
  );
  const missing = missingChecks(
    runs
      .split('\n')
      .map((line) => line.split('\t'))
      .map(([name = '', conclusion = '']) => ({ name, conclusion: conclusion || null })),
  );
  if (missing.length > 0) {
    throw new Error(`This commit is not ready:\n- ${missing.join('\n- ')}`);
  }
  // Its notes may have been corrected by hand, so it is not replaced.
  const drafts = gh(
    'release',
    'list',
    '--json',
    'isDraft,name',
    '--jq',
    '.[] | select(.isDraft).name',
  );
  if (drafts.trim() !== '') {
    throw new Error(`Publish or delete the draft first: ${drafts.trim().replaceAll('\n', ', ')}`);
  }
  const url = execFileSync(
    'gh',
    [
      ...['release', 'create', release.version, '--draft', '--target', commit],
      ...['--title', release.version, '--notes-file', '-'],
    ],
    { cwd: ROOT, encoding: 'utf8', input: notes },
  );
  process.stdout.write(`Read it, correct it if needed, and publish it: ${url}`);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
