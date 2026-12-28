import type { StoreCategory } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import { homeCategories } from './home-categories';

function category(
  slug: string,
  parentId: string | null,
  sortOrder: number,
  measure: StoreCategory['measure'],
  productCount = 1,
): StoreCategory {
  return {
    id: slug,
    parentId,
    slug,
    name: slug,
    sortOrder,
    productCount,
    measure,
    priceFrom: measure === null ? null : { amount: 100, currency: 'UAH' },
    imageUrl: null,
    imageCopies: [],
    languages: ['uk'],
  };
}

const slugs = (list: StoreCategory[]) => homeCategories(list).map((item) => item.slug);

describe('homeCategories', () => {
  it('lists the fabric subcategories first, in place of their parent, then the rest', () => {
    expect(
      slugs([
        category('shoes', null, 0, 'piece'),
        category('boots', 'shoes', 0, 'piece'),
        category('fabrics', null, 1, 'length'),
        category('cotton', 'fabrics', 1, 'length'),
        category('linen', 'fabrics', 0, 'length'),
        category('thin-linen', 'linen', 0, 'length'),
      ]),
    ).toEqual(['linen', 'cotton', 'shoes']);
  });

  it('keeps a fabric category without filled subcategories, and one that mixes measures', () => {
    expect(
      slugs([
        category('craft', null, 0, null, 5),
        category('threads', 'craft', 0, 'piece'),
        category('fabrics', null, 1, 'length'),
        category('silk', 'fabrics', 0, null, 0),
      ]),
    ).toEqual(['fabrics', 'craft']);
  });

  it('leaves out empty categories', () => {
    expect(
      slugs([
        category('empty', null, 0, null, 0),
        category('fabrics', null, 1, 'length'),
        category('linen', 'fabrics', 0, 'length'),
        category('silk', 'fabrics', 1, null, 0),
      ]),
    ).toEqual(['linen']);
  });
});
