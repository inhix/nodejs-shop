import { parseArgs } from 'node:util';

export const DEFAULT_PRODUCTS = 300;
const MAX_PRODUCTS = 5000;

export const USAGE = `Usage: pnpm seed:shop [--products <1-${String(MAX_PRODUCTS)}>] [--no-photos] [--no-orders]

Fills an empty test shop (${String(DEFAULT_PRODUCTS)} products by default): docs/runbooks/test-shop.md.`;

export interface SeedOptions {
  readonly products: number;
  readonly photos: boolean;
  /** Users, discount codes and orders. */
  readonly orders: boolean;
}

/** What to make, or `null` when the arguments make no sense. */
export function seedOptions(argv: readonly string[]): SeedOptions | null {
  // pnpm passes on the `--` people write before a script's own arguments.
  const args = argv.filter((arg) => arg !== '--');
  let values: {
    products?: string | undefined;
    'no-photos'?: boolean | undefined;
    'no-orders'?: boolean | undefined;
  };
  try {
    ({ values } = parseArgs({
      args,
      options: {
        products: { type: 'string' },
        'no-photos': { type: 'boolean' },
        'no-orders': { type: 'boolean' },
      },
    }));
  } catch {
    return null;
  }
  const typed = values.products ?? String(DEFAULT_PRODUCTS);
  const products = /^\d{1,5}$/.test(typed) ? Number(typed) : 0;
  if (products < 1 || products > MAX_PRODUCTS) return null;
  return { products, photos: values['no-photos'] !== true, orders: values['no-orders'] !== true };
}
