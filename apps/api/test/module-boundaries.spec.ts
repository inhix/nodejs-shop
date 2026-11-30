import { fileURLToPath } from 'node:url';

import { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';

import { moduleBoundaries } from '../eslint.module-boundaries.js';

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

  it('lets src/database re-export every table', () => {
    expect(isRejected('src/database/schema.ts', '../catalog/catalog.schema.js')).toBe(false);
  });
});
