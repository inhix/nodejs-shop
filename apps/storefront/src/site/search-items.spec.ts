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
    imageCopies: [],
    languages: ['uk'],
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
  sale: null,
  image: null,
  inStock: true,
  composition: [],
  widthCm: null,
  swatches: [],
  languages: ['uk'],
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

const none = { recent: [], popular: [], categories: [], suggested: null };

/** Rows as short strings, for readable expectations. */
const rows = (items: SearchItem[]) => items.map(itemKey);

describe('searchItems', () => {
  it('before typing: recent searches, the categories as on the home page, the whole catalog', () => {
    expect(rows(searchItems('', { ...none, recent: ['фліс'], categories: loaded }))).toEqual([
      'recent:фліс',
      'category:id-lon',
      'category:id-viskoza',
      'category:id-sorochky',
      'catalog',
    ]);
  });

  it('while typing: the search first, then matching recent searches and the suggestions', () => {
    const suggested = { term: 'ль', searches: [], categories: [linen], products: [product] };
    expect(
      rows(
        searchItems(' ЛЬ ', {
          ...none,
          recent: ['льон на скатертину', 'фліс'],
          categories: loaded,
          suggested,
        }),
      ),
    ).toEqual(['search', 'recent:льон на скатертину', 'category:id-lon', 'product:p1']);
    expect(searchItems(' ЛЬ ', none)).toEqual([{ kind: 'search', query: 'ЛЬ' }]);
  });

  it('until suggestions arrive: loaded categories of any level, fabric first, never empty', () => {
    expect(rows(searchItems('л', { ...none, categories: loaded }))).toEqual([
      'search',
      'category:id-lon',
      'category:id-sorochky',
    ]);
    const many = [1, 2, 3, 4].map((n) => category(`l${String(n)}`, `Льон ${String(n)}`, n));
    expect(searchItems('льон', { ...none, categories: many })).toHaveLength(1 + 3);
  });

  it('keeps suggestions while the text grows, and drops them for another text', () => {
    const suggested = { term: 'ль', searches: [], categories: [], products: [product] };
    expect(rows(searchItems('льон', { ...none, categories: loaded, suggested }))).toEqual([
      'search',
      'product:p1',
    ]);
    expect(rows(searchItems('ві', { ...none, categories: loaded, suggested }))).toEqual([
      'search',
      'category:id-viskoza',
    ]);
    expect(rows(searchItems('', { ...none, categories: [], suggested }))).toEqual(['catalog']);
  });

  it('shows popular searches after the recent ones, without those the customer made', () => {
    const popular = ['льон', 'сатин', 'бавовна'];
    expect(rows(searchItems('', { ...none, recent: ['Сатин'], popular }))).toEqual([
      'recent:Сатин',
      'popular:льон',
      'popular:бавовна',
      'catalog',
    ]);
  });

  it('while typing shows only the popular searches the API suggested, never the text itself', () => {
    const suggested = {
      term: 'ль',
      searches: ['льон', 'білий льон', 'льон у смужку'],
      categories: [],
      products: [],
    };
    const sources = { ...none, recent: ['Білий льон'], popular: ['сатин'], suggested };
    expect(rows(searchItems('Льон', sources))).toEqual([
      'search',
      'recent:Білий льон',
      'popular:льон у смужку',
    ]);
  });

  it('does not repeat a recent search that is exactly the typed text', () => {
    expect(searchItems('фліс', { ...none, recent: ['фліс'] })).toEqual([
      { kind: 'search', query: 'фліс' },
    ]);
  });

  it('shows only the whole catalog before the categories have loaded and with no history', () => {
    expect(searchItems('', none)).toEqual([{ kind: 'catalog' }]);
  });
});
