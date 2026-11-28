/**
 * A module never reads or writes another module's tables (ADR 0001, CLAUDE.md). Tables live
 * in `src/<module>/<module>.schema.ts`; these rules stop other code from importing them, so
 * cross-module access has to go through the owning module's exported service.
 * `src/database/` is exempt: it re-exports every table for the client and drizzle-kit.
 */

/** API modules that own tables. Keep in sync with the module list in CLAUDE.md. */
export const MODULES = [
  'catalog',
  'cart',
  'checkout',
  'orders',
  'payments',
  'inventory',
  'users',
  'shipping',
  'fiscalization',
  'notifications',
];

const MESSAGE =
  "Another module's tables are off limits. Use that module's exported service or its events.";

/**
 * An import path ending in `<module>/<file>.schema(.js)` for one of the given modules, or in
 * `database/schema(.js)`, which re-exports every table.
 *
 * @param {readonly string[]} modules
 */
function forbiddenSchemaImport(modules) {
  return `(^|/)((${modules.join('|')})/[^/]+\\.schema|database/schema)(\\.js)?$`;
}

/**
 * @param {readonly string[]} modules
 * @returns {import('eslint').Linter.RulesRecord}
 */
function restrict(modules) {
  return {
    'no-restricted-imports': [
      'error',
      { patterns: [{ regex: forbiddenSchemaImport(modules), message: MESSAGE }] },
    ],
  };
}

/**
 * Flat-config entries for `apps/api`; paths are relative to the package root.
 *
 * @type {import('eslint').Linter.Config[]}
 */
export const moduleBoundaries = [
  ...MODULES.map((module) => ({
    files: [`src/${module}/**/*.ts`],
    rules: restrict(MODULES.filter((other) => other !== module)),
  })),
  {
    files: ['src/**/*.ts'],
    ignores: [...MODULES.map((module) => `src/${module}/**`), 'src/database/**'],
    rules: restrict(MODULES),
  },
];
