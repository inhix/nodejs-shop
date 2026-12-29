import { parseArgs } from 'node:util';

export const DEFAULT_PRODUCTS = 300;
const MAX_PRODUCTS = 5000;

export const USAGE = `Usage: pnpm seed:shop [--products <1-${String(MAX_PRODUCTS)}>]

Fills an empty test shop (${String(DEFAULT_PRODUCTS)} products by default): docs/runbooks/test-shop.md.`;

/** How many products to make, or `null` when the arguments make no sense. */
export function productCount(argv: readonly string[]): number | null {
  // pnpm passes on the `--` people write before a script's own arguments.
  const args = argv.filter((arg) => arg !== '--');
  let products: string | undefined;
  try {
    ({ products } = parseArgs({ args, options: { products: { type: 'string' } } }).values);
  } catch {
    return null;
  }
  if (products === undefined) return DEFAULT_PRODUCTS;
  const count = /^\d{1,5}$/.test(products) ? Number(products) : 0;
  return count >= 1 && count <= MAX_PRODUCTS ? count : null;
}
