// What a release says about itself (ADR 0042): its version, what changed, what an update needs, and
// whether going back is safe. Only text in and out; `prepare-release.mjs` reads git and GitHub.
import { parseEnv } from 'node:util';

/**
 * @typedef {'auto' | 'patch' | 'minor' | 'major'} Bump
 * @typedef {{ type: string, scope: string, unsafe: boolean, text: string }} Change
 * @typedef {{ name: string, sql: string }} Migration
 * @typedef {object} Release
 * @property {string} version
 * @property {string | undefined} previous the version before; undefined for the first release
 * @property {Change[]} changes newest first
 * @property {string} settingsBefore .env.example of the version before
 * @property {string} settingsNow
 * @property {Migration[]} migrations the new ones, in order
 * @property {string[]} changedMigrations names of older ones that were edited or removed
 * @property {string[]} newEvents
 * @property {string} compareUrl
 */

const VERSION = /^v(\d+)\.(\d+)\.(\d+)$/;

/** @param {string} tag */
export function isVersion(tag) {
  return VERSION.test(tag);
}

/**
 * @param {string | undefined} previous
 * @param {Bump} bump
 * @param {readonly Change[]} changes
 */
export function nextVersion(previous, bump, changes) {
  // Before the shop opens. The owner chooses `major` for v1.0.0.
  if (previous === undefined) return bump === 'major' ? 'v1.0.0' : 'v0.1.0';
  const [major = 0, minor = 0, patch = 0] = (VERSION.exec(previous) ?? []).slice(1).map(Number);
  const part = bump === 'auto' ? (changes.some(isFeature) ? 'minor' : 'patch') : bump;
  if (part === 'major') return `v${String(major + 1)}.0.0`;
  if (part === 'minor') return `v${String(major)}.${String(minor + 1)}.0`;
  return `v${String(major)}.${String(minor)}.${String(patch + 1)}`;
}

/**
 * A commit subject on `main`, which is a PR title that passed commitlint.
 * @param {string} subject
 * @returns {Change}
 */
export function parseChange(subject) {
  const match = /^(\w+)(?:\(([^)]*)\))?(!?): (.*)$/.exec(subject);
  if (match === null) return { type: 'other', scope: '', unsafe: false, text: subject };
  const [, type = '', scope = '', mark = '', text = ''] = match;
  return { type, scope, unsafe: mark === '!', text };
}

/** Scopes that change nothing in the running shop. */
const NOT_THE_SHOP = new Set(['ci', 'config', 'deps', 'docs', 'e2e', 'infra', 'repo']);

/** @param {Change} change */
function isFeature(change) {
  return change.type === 'feat' && !NOT_THE_SHOP.has(change.scope);
}

/** @param {Change} change */
function isFix(change) {
  return (change.type === 'fix' || change.type === 'perf') && !NOT_THE_SHOP.has(change.scope);
}

/**
 * The settings an .env.example names, also those it only shows as a comment (`# NAME=value`).
 * @param {string} file
 * @returns {string[]}
 */
export function settingNames(file) {
  return Object.keys(parseEnv(file.replaceAll(/^# (?=[A-Z][A-Z0-9_]*=)/gm, '')));
}

const NAME = String.raw`(?:"public"\.)?"(\w+)"`;

/**
 * The statements the version before may not survive. Only what is known to be harmless passes:
 * anything else counts as unsafe, so a new kind of statement errs on the careful side.
 * @param {readonly Migration[]} migrations
 * @returns {{ migration: string, statement: string }[]}
 */
export function unsafeStatements(migrations) {
  /** @type {Set<string>} */
  const newTables = new Set();
  /** @type {Set<string>} "table.column" */
  const newColumns = new Set();

  /** @param {string} statement */
  function isSafe(statement) {
    const created = new RegExp(`^CREATE TABLE ${NAME} \\(`, 'i').exec(statement);
    if (created?.[1] !== undefined) {
      newTables.add(created[1]);
      return true;
    }
    if (/^CREATE INDEX /i.test(statement)) return true;
    const unique = new RegExp(`^CREATE UNIQUE INDEX "\\w+" ON ${NAME} `, 'i').exec(statement);
    if (unique?.[1] !== undefined) return newTables.has(unique[1]);

    const altered = new RegExp(`^ALTER TABLE ${NAME} (.*)$`, 'i').exec(statement);
    if (altered?.[1] === undefined || altered[2] === undefined) return false;
    const [, table, action] = altered;
    // The version before does not know the table, unless it takes over an old one's name.
    if (newTables.has(table)) return !/\bRENAME\b/i.test(action);
    // Several actions in one statement: only the first would be looked at.
    if (/,\s*(ADD|ALTER|DROP|RENAME|SET)\b/i.test(action)) return false;

    const column = /^ADD COLUMN "(\w+)" (.*)$/i.exec(action);
    if (column?.[1] !== undefined && column[2] !== undefined) {
      newColumns.add(`${table}.${column[1]}`);
      // The version before leaves the column out when it adds a row.
      if (/\b(CHECK|PRIMARY|REFERENCES|UNIQUE)\b/i.test(column[2])) return false;
      return !/\bNOT NULL\b/i.test(column[2]) || /\bDEFAULT\b/i.test(column[2]);
    }
    // A rule about new columns only: the version before never fills them.
    const rule = /^ADD CONSTRAINT "\w+" (CHECK|FOREIGN KEY) (.*)$/i.exec(action);
    if (rule?.[1] === undefined || rule[2] === undefined) return false;
    const names =
      rule[1].toUpperCase() === 'CHECK'
        ? [...rule[2].matchAll(/"(\w+)"\."(\w+)"/g)].map((name) => name.slice(1).join('.'))
        : [...(/^\(([^)]*)\)/.exec(rule[2])?.[1] ?? '').matchAll(/"(\w+)"/g)].map((name) =>
            [table, name[1]].join('.'),
          );
    return names.length > 0 && names.every((name) => newColumns.has(name));
  }

  return migrations.flatMap(({ name, sql }) =>
    sql
      .replaceAll(/--.*$/gm, '')
      .split(';')
      .map((statement) => statement.replaceAll(/\s+/g, ' ').trim())
      .filter((statement) => statement !== '' && !isSafe(statement))
      .map((statement) => ({ migration: name, statement })),
  );
}

/**
 * Why the version before may not run on what this release leaves behind; empty when it may.
 * @param {Pick<Release, 'changes' | 'migrations' | 'changedMigrations' | 'newEvents'>} release
 * @returns {string[]}
 */
export function reasonsAgainstGoingBack({ changes, migrations, changedMigrations, newEvents }) {
  return [
    ...changes
      .filter((change) => change.unsafe)
      .map((change) => `Marked as unsafe by its author: ${plain(change.text)}`),
    ...unsafeStatements(migrations).map(
      ({ migration, statement }) =>
        `\`${migration}\`: \`${shorten(statement).replaceAll('`', "'")}\``,
    ),
    ...changedMigrations.map((name) => `\`${name}\` was changed after an earlier release`),
    ...newEvents.map((type) => `New event \`${type}\`: the older worker would lose it`),
  ];
}

/**
 * The notes, in Markdown. The first section decides about an update, so it comes first.
 * @param {Release} release
 */
export function releaseNotes(release) {
  const { previous, changes, migrations } = release;
  if (previous === undefined) {
    return [
      'The first release: everything the shop can do so far.',
      `**Settings:** \`.env.example\` lists them. **Database:** ${count(migrations.length, 'migration')}.`,
      `[All changes](${release.compareUrl})`,
    ].join('\n\n');
  }
  const before = settingNames(release.settingsBefore);
  const now = settingNames(release.settingsNow);
  const added = now.filter((name) => !before.includes(name));
  const removed = before.filter((name) => !now.includes(name));
  const features = changes.filter(isFeature);
  const fixes = changes.filter(isFix);
  const others = changes.length - features.length - fixes.length;

  return [
    '## Before you update',
    ...goingBack(previous, release),
    names('New settings', added, 'see `.env.example`'),
    names('Settings no longer used', removed),
    names(
      'Database changes',
      migrations.map(({ name }) => name),
    ),
    ...section('New', features),
    ...section('Fixed', fixes),
    ...(others === 0
      ? []
      : ['## Other', `${count(others, 'change')} to tests, documents, tools and libraries.`]),
    `[All changes](${release.compareUrl})`,
  ].join('\n\n');
}

/**
 * @param {string} previous
 * @param {Release} release
 */
function goingBack(previous, release) {
  const reasons = reasonsAgainstGoingBack(release);
  if (reasons.length === 0) {
    return [
      `**Going back to ${previous} is safe,** as far as a script can tell. Start its images and do not run its migrations.`,
    ];
  }
  return [
    `**Going back to ${previous} is not safe.** If something is wrong, it needs a new release.`,
    reasons.map((reason) => `- ${reason}`).join('\n'),
  ];
}

/**
 * @param {string} title
 * @param {readonly string[]} list
 * @param {string} [hint]
 */
function names(title, list, hint) {
  if (list.length === 0) return `**${title}:** none.`;
  const text = list.map((name) => `\`${name}\``).join(', ');
  return `**${title}:** ${text}${hint === undefined ? '' : ` (${hint})`}.`;
}

/**
 * @param {string} title
 * @param {readonly Change[]} changes
 */
function section(title, changes) {
  if (changes.length === 0) return [];
  return [
    `## ${title}`,
    changes.map(({ scope, text }) => `- **${scope || 'shop'}:** ${plain(text)}`).join('\n'),
  ];
}

/** An `@name` in the notes would notify that GitHub user. @param {string} text */
function plain(text) {
  return text.replaceAll('@', '@\u200B');
}

/** @param {string} text */
function shorten(text) {
  return text.length <= 120 ? text : `${text.slice(0, 117)}...`;
}

/**
 * @param {number} number
 * @param {string} word
 */
function count(number, word) {
  return `${String(number)} ${word}${number === 1 ? '' : 's'}`;
}
