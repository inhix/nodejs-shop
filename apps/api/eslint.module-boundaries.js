/**
 * A module never reads or writes another module's tables (ADR 0001, CLAUDE.md). Tables live
 * in `src/<module>/<module>.schema.ts`; these rules stop other code from reaching them, so
 * cross-module access has to go through the owning module's exported service.
 * `src/database/` is exempt: it re-exports every table for the client and drizzle-kit.
 *
 * Importing a schema is the obvious way in. The others (#113, D6), also refused:
 * - `db.query.<table>`: the shared Drizzle client knows every table, so no import is needed;
 * - a table's name in a `sql` template, for raw SQL;
 * - a dynamic `import()` of a schema file;
 * - re-exporting a schema or a table, so another module could import it from a plain file.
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
  'settings',
  'support',
  'feedback',
  // Shared infrastructure (audit log, outbox): its tables are written only through its services.
  'platform',
];

/**
 * Each module's tables, by their SQL names. module-boundaries.spec.ts checks this against the
 * tables the schema files export, so a new table cannot be left out.
 *
 * @type {Readonly<Record<string, readonly string[]>>}
 */
export const MODULE_TABLES = {
  cart: ['cart_items', 'carts'],
  catalog: [
    'back_in_stock_requests',
    'categories',
    'category_old_slugs',
    'details_templates',
    'hidden_searches',
    'photo_sizes',
    'product_details',
    'product_images',
    'product_old_slugs',
    'product_popularity',
    'product_ratings',
    'product_variants',
    'products',
    'search_counts',
  ],
  checkout: ['cod_blocks', 'discount_codes', 'discount_redemptions'],
  fiscalization: ['fiscal_receipts'],
  feedback: ['product_reviews', 'review_photos'],
  inventory: ['inventory_reservations', 'stock_levels'],
  notifications: ['email_messages'],
  orders: ['order_items', 'order_staff_notes', 'order_status_history', 'orders'],
  payments: ['payment_events', 'payments', 'payout_checks', 'refunds'],
  platform: ['audit_log', 'outbox_events'],
  shipping: ['delivery_cities', 'pickup_points', 'shipments'],
  settings: ['page_versions', 'shop_settings'],
  support: ['support_messages'],
  users: ['second_factor_recovery_codes', 'second_factors', 'sessions', 'users'],
};

const MESSAGE =
  "Another module's tables are off limits. Use that module's exported service or its events.";

/** `product_variants` -> `productVariants`, the name a table is exported and queried by. */
const exportName = (/** @type {string} */ table) =>
  table.replaceAll(/_([a-z])/g, (_match, letter) => String(letter).toUpperCase());

/** The tables of the given modules. */
const tablesOf = (/** @type {readonly string[]} */ modules) =>
  modules.flatMap((module) => MODULE_TABLES[module] ?? []);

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

/** Any schema file, or `database/schema`. */
const ANY_SCHEMA = String.raw`/(\.schema|(^|\/)database\/schema)(\.js)?$/`;

/**
 * @param {readonly string[]} modules whose tables the files may not reach
 * @returns {import('eslint').Linter.RulesRecord}
 */
function restrict(modules) {
  const tables = tablesOf(modules);
  const syntax = [
    { selector: `ImportExpression[source.value=${ANY_SCHEMA}]`, message: MESSAGE },
    {
      selector: `:matches(ExportAllDeclaration, ExportNamedDeclaration)[source.value=${ANY_SCHEMA}]`,
      message: 'Only src/database/schema.ts re-exports tables.',
    },
    {
      selector: `ExportSpecifier[local.name=/^(${tablesOf(Object.keys(MODULE_TABLES)).map(exportName).join('|')})$/]`,
      message: 'Only src/database/schema.ts re-exports tables.',
    },
  ];
  if (tables.length > 0) {
    syntax.push(
      {
        selector: `MemberExpression[object.property.name='query'][property.name=/^(${tables.map(exportName).join('|')})$/]`,
        message: MESSAGE,
      },
      {
        selector: `TaggedTemplateExpression[tag.name='sql'] TemplateElement[value.raw=/\\b(${tables.join('|')})\\b/]`,
        message: MESSAGE,
      },
    );
  }
  return {
    'no-restricted-imports': [
      'error',
      { patterns: [{ regex: forbiddenSchemaImport(modules), message: MESSAGE }] },
    ],
    'no-restricted-syntax': ['error', ...syntax],
  };
}

/**
 * Flat-config entries for `apps/api`; paths are relative to the package root. Each file matches
 * exactly one entry: a later entry would replace, not extend, an earlier entry's rule.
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
    ignores: [
      ...MODULES.map((module) => `src/${module}/**`),
      'src/database/**',
      // `pnpm seed:shop` gives a test shop accounts, parcels and a past, which no service offers.
      'src/dev/test-shop/direct-writes.ts',
    ],
    rules: restrict(MODULES),
  },
];
