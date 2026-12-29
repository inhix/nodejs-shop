import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

import type { BulkProducts } from './bulk-products';
import { ProductResults } from './product-results';

const given = vi.hoisted(() => ({ filters: [] as unknown[] }));
vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('./bulk-products', () => ({
  BulkProducts: ({ filter }: Parameters<typeof BulkProducts>[0]) => {
    given.filters.push(filter);
    return null;
  },
}));

it('hands every filter of the list to "choose all found", so no other product is changed (#775)', () => {
  const category = '01937a5e-0000-7000-8000-00000000000c';
  const narrowed = { q: 'льон', status: 'active', untranslated: 'ru' } as const;
  renderToStaticMarkup(
    createElement(ProductResults, {
      view: { ...narrowed, category, cursor: 'abc' },
      loaded: { ok: true, data: { items: [], nextCursor: null } },
      categories: [],
      languages: ['uk'],
    }),
  );
  expect(given.filters).toEqual([{ ...narrowed, categoryId: category }]);
});
