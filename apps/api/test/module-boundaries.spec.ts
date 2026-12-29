import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { getTableName, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';

import { MODULE_TABLES, MODULES, moduleBoundaries } from '../eslint.module-boundaries.js';

const API_ROOT = fileURLToPath(new URL('..', import.meta.url));
const linter = new Linter({ configType: 'flat', cwd: API_ROOT });

/** Whether the module-boundary rule rejects `importPath` imported from `file`. */
function isRejected(file: string, importPath: string): boolean {
  const messages = linter.verify(
    `import { x } from '${importPath}';\nexport { x };\n`,
    [{ files: ['**/*.ts'] }, ...moduleBoundaries],
    { filename: `${API_ROOT}${file}` },
  );
  return messages.some((message) => message.ruleId === 'no-restricted-imports');
}

describe('module boundaries (eslint.module-boundaries.js)', () => {
  it("rejects a module importing another module's tables", () => {
    expect(isRejected('src/orders/orders.service.ts', '../catalog/catalog.schema.js')).toBe(true);
    expect(isRejected('src/orders/sub/x.ts', '../../inventory/inventory.schema.js')).toBe(true);
  });

  it('rejects a module reaching every table through database/schema', () => {
    expect(isRejected('src/orders/orders.service.ts', '../database/schema.js')).toBe(true);
  });

  it('allows a module its own tables and the shared database helpers', () => {
    expect(isRejected('src/orders/orders.service.ts', './orders.schema.js')).toBe(false);
    expect(isRejected('src/orders/orders.service.ts', '../database/drizzle.js')).toBe(false);
    expect(isRejected('src/orders/orders.service.ts', '../catalog/catalog.service.js')).toBe(false);
  });

  it("lets a schema file import another module's schema, to declare a foreign key", () => {
    expect(isRejected('src/inventory/inventory.schema.ts', '../catalog/catalog.schema.js')).toBe(
      false,
    );
    expect(isRejected('src/inventory/inventory.schema.ts', '../orders/orders.schema.js')).toBe(
      false,
    );
  });

  it('still keeps schema files away from database/schema, and services away from tables', () => {
    expect(isRejected('src/inventory/inventory.schema.ts', '../database/schema.js')).toBe(true);
    // Only `*.schema.ts` is exempt: a file that merely sits next to it is not.
    expect(isRejected('src/inventory/inventory.service.ts', '../catalog/catalog.schema.js')).toBe(
      true,
    );
  });

  it('rejects tables imported from outside any module', () => {
    expect(isRejected('src/health/probe.ts', '../catalog/catalog.schema.js')).toBe(true);
  });

  it('lets one file of the test shop seed write tables, and no other of its files', () => {
    const table = '../../orders/orders.schema.js';
    expect(isRejected('src/dev/test-shop/direct-writes.ts', table)).toBe(false);
    expect(isRejected('src/dev/test-shop/fill-people.ts', table)).toBe(true);
    expect(isRejected('src/dev/direct-writes.ts', '../orders/orders.schema.js')).toBe(true);
  });

  it('lets src/database re-export every table', () => {
    expect(isRejected('src/database/schema.ts', '../catalog/catalog.schema.js')).toBe(false);
  });

  // The ways around an import that the review found (#113, D6).
  describe('without importing a schema', () => {
    it("rejects querying another module's table through the shared client", () => {
      expect(refusals('src/orders/x.ts', 'void db.query.productVariants.findMany();')).toEqual([
        'no-restricted-syntax',
      ]);
      expect(refusals('src/health/x.ts', 'void db.query.users.findFirst();')).toEqual([
        'no-restricted-syntax',
      ]);
      expect(refusals('src/orders/x.ts', 'void db.query.orders.findMany();')).toEqual([]);
    });

    it("rejects another module's table in raw SQL", () => {
      expect(
        refusals('src/orders/x.ts', 'void sql`UPDATE stock_levels SET reserved = 0`;'),
      ).toEqual(['no-restricted-syntax']);
      expect(
        refusals('src/orders/x.ts', 'void sql`SELECT 1 FROM orders o JOIN ${t} ON true`;'),
      ).toEqual([]);
      // Whole names only: a column that contains a table's name is not that table.
      expect(
        refusals('src/inventory/x.ts', 'void sql`SELECT reorders, product_ids FROM y`;'),
      ).toEqual([]);
    });

    it('rejects a dynamic import of any schema', () => {
      expect(refusals('src/orders/x.ts', "void import('../catalog/catalog.schema.js');")).toEqual([
        'no-restricted-syntax',
      ]);
      expect(refusals('src/orders/x.ts', "void import('../database/schema.js');")).toEqual([
        'no-restricted-syntax',
      ]);
    });

    it('rejects re-exporting a schema or a table, even within its own module', () => {
      expect(refusals('src/catalog/tables.ts', "export * from './catalog.schema.js';")).toEqual([
        'no-restricted-syntax',
      ]);
      expect(
        refusals('src/catalog/tables.ts', "export { products } from './catalog.schema.js';"),
      ).toEqual(['no-restricted-syntax']);
      expect(
        refusals(
          'src/catalog/tables.ts',
          "import { products } from './catalog.schema.js';\nexport { products };",
        ),
      ).toEqual(['no-restricted-syntax']);
      expect(
        refusals(
          'src/database/schema.ts',
          "export { products } from '../catalog/catalog.schema.js';",
        ),
      ).toEqual([]);
    });
  });

  it('lists every table under the module whose schema exports it', async () => {
    const found: Record<string, string[]> = {};
    for (const module of MODULES) {
      const folder = join(API_ROOT, 'src', module);
      if (!existsSync(folder)) continue;
      const files = readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter((file) =>
        file.endsWith('.schema.ts'),
      );
      for (const file of files) {
        const exports = (await import(pathToFileURL(join(folder, file)).href)) as Record<
          string,
          unknown
        >;
        for (const value of Object.values(exports)) {
          if (is(value, PgTable)) (found[module] ??= []).push(getTableName(value));
        }
      }
    }
    const sorted = (tables: Record<string, readonly string[]>) =>
      Object.fromEntries(Object.entries(tables).map(([key, list]) => [key, [...list].sort()]));
    expect(sorted(found)).toEqual(sorted(MODULE_TABLES));
  });
});

/** The rules that reject `code` written in `file`. */
function refusals(file: string, code: string): string[] {
  const messages = linter.verify(code, [{ files: ['**/*.ts'] }, ...moduleBoundaries], {
    filename: `${API_ROOT}${file}`,
  });
  return [...new Set(messages.map((message) => message.ruleId ?? message.message))];
}
