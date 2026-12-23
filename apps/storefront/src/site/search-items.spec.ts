import type { StoreCategory } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import { searchItems } from './search-items';

function category(slug: string, name: string, sortOrder: number, parentId: string | null = null) {
  return {
    id: `id-${slug}`,
    parentId,
    slug,
    name,
    sortOrder,
    productCount: 1,
    measure: 'length',
    priceFrom: { amount: 24_550, currency: 'UAH' },
    imageUrl: `https://media.example/${slug}.jpg`,
  } satisfies StoreCategory;
}

const categories = [
  category('viskoza', 'Віскоза', 2),
  category('lon', 'Льон', 1),
  category('lon-pobutovyi', 'Льон побутовий', 0, 'id-lon'),
];

describe('searchItems', () => {
  it('before typing: recent searches, top-level categories in order, then the whole catalog', () => {
    expect(searchItems('', ['фліс'], categories)).toEqual([
      { kind: 'recent', query: 'фліс' },
      { kind: 'category', slug: 'lon', name: 'Льон', imageUrl: 'https://media.example/lon.jpg' },
      {
        kind: 'category',
        slug: 'viskoza',
        name: 'Віскоза',
        imageUrl: 'https://media.example/viskoza.jpg',
      },
      { kind: 'catalog' },
    ]);
  });

  it('while typing: the search first, then matching recent searches and top-level categories', () => {
    expect(searchItems(' ЛЬ ', ['льон на скатертину', 'фліс'], categories)).toEqual([
      { kind: 'search', query: 'ЛЬ' },
      { kind: 'recent', query: 'льон на скатертину' },
      { kind: 'category', slug: 'lon', name: 'Льон', imageUrl: 'https://media.example/lon.jpg' },
    ]);
  });

  it('does not repeat a recent search that is exactly the typed text', () => {
    expect(searchItems('фліс', ['фліс'], [])).toEqual([{ kind: 'search', query: 'фліс' }]);
  });

  it('shows only the whole catalog before the categories have loaded and with no history', () => {
    expect(searchItems('', [], [])).toEqual([{ kind: 'catalog' }]);
  });
});
