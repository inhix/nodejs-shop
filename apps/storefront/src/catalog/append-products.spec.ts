import type { ProductSummary } from '@shop/contracts';
import { expect, it } from 'vitest';

import { appendProducts } from './append-products';

it('adds a page, but no product that is shown already (#779)', () => {
  const product = (id: string, inStock = true) => ({ id, inStock }) as ProductSummary;
  const shown = [product('a'), product('b')];
  const list = appendProducts(shown, [product('c'), product('a', false)]);
  expect(list).toEqual([product('a'), product('b'), product('c')]);
});
