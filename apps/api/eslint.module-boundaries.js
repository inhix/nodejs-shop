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
  // Shared infrastructure (audit log, outbox): its tables are written only through its services.
  'platform',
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
  const targets = ['database/schema'];
  if (modules.length > 0) targets.unshift(`(${modules.join('|')})/[^/]+\\.schema`);
  return `(^|/)(${targets.join('|')})(\\.js)?$`;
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
    ignores: [`src/${module}/**/*.schema.ts`],
    rules: restrict(MODULES.filter((other) => other !== module)),
  })),
  // A schema file may import another module's schema, only to declare a foreign key: Drizzle
  // needs the referenced table. Real foreign keys between modules are intended (docs/architecture.md).
  {
    files: MODULES.map((module) => `src/${module}/**/*.schema.ts`),
    rules: restrict([]),
  },
  {
    files: ['src/**/*.ts'],
    ignores: [...MODULES.map((module) => `src/${module}/**`), 'src/database/**'],
    rules: restrict(MODULES),
  },
];
