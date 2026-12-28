import type { ProductSummary } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import { homeFabrics } from './home-fabrics';

function products(prefix: string, count: number): ProductSummary[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `${prefix}${String(index + 1)}`,
    slug: `${prefix}${String(index + 1)}`,
    name: prefix,
    categoryId: 'fabric',
    measure: 'length',
    priceFrom: { amount: 100, currency: 'UAH' },
    sale: null,
    image: null,
    inStock: true,
    composition: [],
    widthCm: null,
    swatches: [],
    languages: ['uk'],
  }));
}
const ids = (list: readonly ProductSummary[]) => list.map((product) => product.id);
const newest = products('n', 14);

describe('homeFabrics', () => {
  it('shows the next newest products under "more" without popular fabrics', () => {
    const { hero, grid } = homeFabrics(newest, []);
    expect(ids(hero)).toEqual(['n1', 'n2', 'n3', 'n4', 'n5', 'n6']);
    expect(grid.title).toBe('more');
    expect(ids(grid.products)).toEqual(['n7', 'n8', 'n9', 'n10', 'n11', 'n12', 'n13', 'n14']);
  });

  it('shows only fabric under "more": the heading says so (#432, Q10)', () => {
    const mixed = newest.map((product, index) => ({
      ...product,
      measure: index % 2 === 0 ? ('piece' as const) : ('length' as const),
    }));
    const { hero, grid } = homeFabrics(mixed, []);
    expect(hero).toHaveLength(6);
    expect(ids(grid.products)).toEqual(['n8', 'n10', 'n12', 'n14']);
  });

  it('shows only popular fabrics, in their order, from four', () => {
    expect(homeFabrics(newest, products('p', 3)).grid.title).toBe('more');
    const { grid } = homeFabrics(newest, products('p', 4));
    expect(grid.title).toBe('popular');
    expect(ids(grid.products)).toEqual(['p1', 'p2', 'p3', 'p4']);
  });

  it('shows at most eight', () => {
    expect(ids(homeFabrics(newest, products('p', 9)).grid.products)).toEqual(ids(products('p', 8)));
  });

  it('leaves out what the hero shows, before counting to four', () => {
    const popular = [...newest.slice(4, 8), ...products('p', 1)];
    expect(homeFabrics(newest, popular).grid.title).toBe('more');
    const { grid } = homeFabrics(newest, [...popular, ...products('q', 1)]);
    expect(ids(grid.products)).toEqual(['n7', 'n8', 'p1', 'q1']);
  });

  it('still shows popular fabrics when the newest did not load', () => {
    const { hero, grid } = homeFabrics([], products('p', 5));
    expect(hero).toEqual([]);
    expect(grid.products).toHaveLength(5);
  });
});
