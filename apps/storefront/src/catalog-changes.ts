import 'server-only';

/**
 * How often staff have changed the catalog since this server started, as far as it was told
 * (#643). What is kept in memory remembers the number it was made at, and is out of date once the
 * number has moved on.
 *
 * On `globalThis`: Next.js loads a module once for the pages, again for route handlers and again
 * for the proxy, so a plain variable set by `/api/refresh` would not reach the other two.
 */
const KEY = Symbol.for('shop.catalog-changes');

type Holder = typeof globalThis & { [KEY]?: number };

export function catalogChanges(): number {
  return (globalThis as Holder)[KEY] ?? 0;
}

export function countCatalogChange(): void {
  (globalThis as Holder)[KEY] = catalogChanges() + 1;
}
