import type { ProductSummary, StoreCategory } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import { itemKey, searchItems } from './search-items';
import type { SearchItem } from './search-items';

function category(
  slug: string,
  name: string,
  sortOrder: number,
  options: Partial<StoreCategory> = {},
): StoreCategory {
  return {
    id: `id-${slug}`,
    parentId: null,
    slug,
    name,
    sortOrder,
    productCount: 1,
    measure: 'length',
    priceFrom: { amount: 24_550, currency: 'UAH' },
    imageUrl: null,
    ...options,
  };
}

const product: ProductSummary = {
  id: 'p1',
  slug: 'lon-synii',
  name: 'Льон синій',
  categoryId: 'id-lon',
  measure: 'length',
  priceFrom: { amount: 30_000, currency: 'UAH' },
  image: null,
  inStock: true,
  composition: [],
  widthCm: null,
  swatches: [],
};

const linen = category('lon', 'Льон', 1, { parentId: 'id-tkanyny' });
const shirts = category('sorochky', 'Лляні сорочки', 0, { measure: 'piece' });
const loaded = [
  shirts,
  category('tkanyny', 'Тканини', 5),
  category('viskoza', 'Віскоза', 2, { parentId: 'id-tkanyny' }),
  linen,
  category('poroznia', 'Льон порожній', 0, { parentId: 'id-tkanyny', productCount: 0 }),
];

/** Rows as short strings, for readable expectations. */
const rows = (items: SearchItem[]) => items.map(itemKey);

describe('searchItems', () => {
  it('before typing: recent searches, the categories as on the home page, the whole catalog', () => {
    expect(rows(searchItems('', ['фліс'], loaded, null))).toEqual([
      'recent:фліс',
      'category:id-lon',
      'category:id-viskoza',
      'category:id-sorochky',
      'catalog',
    ]);
  });

  it('while typing: the search first, then matching recent searches and the suggestions', () => {
    const suggested = { term: 'ль', searches: [], categories: [linen], products: [product] };
    expect(rows(searchItems(' ЛЬ ', ['льон на скатертину', 'фліс'], loaded, suggested))).toEqual([
      'search',
      'recent:льон на скатертину',
      'category:id-lon',
      'product:p1',
    ]);
    expect(searchItems(' ЛЬ ', [], [], null)).toEqual([{ kind: 'search', query: 'ЛЬ' }]);
  });

  it('until suggestions arrive: loaded categories of any level, fabric first, never empty', () => {
    expect(rows(searchItems('л', [], loaded, null))).toEqual([
      'search',
      'category:id-lon',
      'category:id-sorochky',
    ]);
    const many = [1, 2, 3, 4].map((n) => category(`l${String(n)}`, `Льон ${String(n)}`, n));
    expect(searchItems('льон', [], many, null)).toHaveLength(1 + 3);
  });

  it('keeps suggestions while the text grows, and drops them for another text', () => {
    const suggested = { term: 'ль', searches: [], categories: [], products: [product] };
    expect(rows(searchItems('льон', [], loaded, suggested))).toEqual(['search', 'product:p1']);
    expect(rows(searchItems('ві', [], loaded, suggested))).toEqual([
      'search',
      'category:id-viskoza',
    ]);
    expect(rows(searchItems('', [], [], suggested))).toEqual(['catalog']);
  });

  it('does not repeat a recent search that is exactly the typed text', () => {
    expect(searchItems('фліс', ['фліс'], [], null)).toEqual([{ kind: 'search', query: 'фліс' }]);
  });

  it('shows only the whole catalog before the categories have loaded and with no history', () => {
    expect(searchItems('', [], [], null)).toEqual([{ kind: 'catalog' }]);
  });
});
