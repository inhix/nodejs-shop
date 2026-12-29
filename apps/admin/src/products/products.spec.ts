import { adminProductListQuerySchema, LOCALES, PRODUCT_STATUSES } from '@shop/contracts';
import type { AdminProductList, AdminProductSummary, Locale } from '@shop/contracts';
import type { Loaded } from '@shop/next-session/api-result';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import messages from '../../messages/uk.json';
import { isFiltered, parseProductsView, productsHref, toApiQuery } from './list-query';
import type { ProductsView } from './list-query';
import { ProductFilters } from './product-filters';
import { ProductResults } from './product-results';

const ID = '01937a5e-0000-7000-8000-000000000001';
const CATEGORY = '01937a5e-0000-7000-8000-00000000000c';
const uah = (amount: number) => ({ amount, currency: 'UAH' });

const FABRIC: AdminProductSummary = {
  id: ID,
  categoryId: CATEGORY,
  slug: 'lon',
  name: { uk: 'Льон пом’якшений' },
  description: null,
  seoTitle: null,
  seoDescription: null,
  status: 'active',
  samplePrice: null,
  version: 1,
  createdAt: '2026-12-23T22:30:00.000Z',
  updatedAt: '2026-12-23T22:30:00.000Z',
  variantCount: 3,
  imageUrl: 'https://media.shop.test/products/a.webp',
  imageCopies: [],
  measure: 'length',
  price: { from: uah(25_050), to: uah(30_000) },
  stock: { available: 453, soldOutVariants: 1 },
};

describe('the products page address', () => {
  it('reads every filter and leaves out what makes no sense', () => {
    const params = { q: ' льон ', category: CATEGORY, status: 'draft', cursor: 'eyJhIjoxfQ' };
    expect(parseProductsView(params)).toEqual({ ...params, q: 'льон' });
    expect(
      parseProductsView({
        q: 'x'.repeat(101),
        category: 'льон',
        status: ['draft', 'active'],
        // Every product has a Ukrainian name.
        untranslated: 'uk',
        cursor: 'не курсор',
      }),
    ).toEqual({});
    expect(parseProductsView({ q: ' ', category: '', status: '' })).toEqual({});
  });

  it('is read back as the same view, and is always a query the API accepts', () => {
    const views: ProductsView[] = [
      {},
      { q: 'льон & бавовна', category: CATEGORY, cursor: 'a-b_c' },
      { untranslated: 'en' },
      { untranslated: 'ru' },
      ...PRODUCT_STATUSES.map((status) => ({ status })),
    ];
    for (const view of views) {
      const url = new URL(productsHref(view), 'http://admin.test');
      expect(parseProductsView(Object.fromEntries(url.searchParams))).toEqual(view);
      const query = { ...toApiQuery(view), limit: '40' };
      expect(adminProductListQuerySchema.safeParse(query).success).toBe(true);
    }
  });

  it('knows whether staff narrowed the list', () => {
    expect(isFiltered({ cursor: 'abc' })).toBe(false);
    expect(isFiltered({ status: 'draft' })).toBe(true);
    expect(isFiltered({ untranslated: 'ru' })).toBe(true);
  });
});

/** The rendered HTML, with every kind of space as a plain one. */
function html(element: ReturnType<typeof createElement>): string {
  const props = { locale: 'uk' as const, messages, timeZone: 'Europe/Kyiv', children: element };
  return renderToStaticMarkup(createElement(NextIntlClientProvider, props)).replaceAll(
    /[\u00a0\u202f]|&nbsp;/g,
    ' ',
  );
}

const categories = [{ id: CATEGORY, name: 'Льон', level: 2 }];
const results = (
  view: ProductsView,
  loaded: Loaded<AdminProductList>,
  languages: readonly Locale[] = LOCALES,
) => html(createElement(ProductResults, { view, loaded, categories, languages }));
const page = (items: AdminProductSummary[], nextCursor: string | null = null) =>
  ({ ok: true, data: { items, nextCursor } }) as const;

describe('ProductResults', () => {
  it('shows fabric in metres, with its prices as staff enter them', () => {
    const shown = results({}, page([FABRIC]));
    for (const text of [
      `/products/${ID}`,
      'Льон пом’якшений',
      'media.shop.test/products/a.webp',
      '>Льон<',
      '3 варіанти',
      '250,50 ₴ – 300,00 ₴/м',
      '45,3 м',
      'закінчилось: 1 з 3',
      'У продажу',
    ]) {
      expect(shown).toContain(text);
    }
  });

  it('shows pieces, one price, and when nothing is left', () => {
    const piece: AdminProductSummary = {
      ...FABRIC,
      categoryId: ID,
      status: 'archived',
      variantCount: 1,
      imageUrl: null,
      imageCopies: [],
      measure: 'piece',
      price: { from: uah(12_500), to: uah(12_500) },
      stock: { available: 0, soldOutVariants: 1 },
    };
    const shown = results({}, page([piece]));
    for (const text of ['>125,00 ₴<', '0 шт.', 'закінчився', '1 варіант', 'В архіві']) {
      expect(shown).toContain(text);
    }
    expect(shown).not.toContain('/м');
    expect(shown).not.toContain('<img');
    const stocked = { ...piece, stock: { available: 1200, soldOutVariants: 0 } };
    expect(results({}, page([stocked]))).toContain('1 200 шт.');
    expect(results({}, page([stocked]))).not.toContain('закінч');
  });

  it('shows the languages without a name that customers can choose (#775)', () => {
    const named = (name: AdminProductSummary['name']) => page([{ ...FABRIC, name }]);
    const all = { uk: 'Льон', en: 'Linen', ru: 'Лён' };
    expect(results({}, named({ uk: 'Льон' }))).toContain('>Без перекладу: EN, RU<');
    expect(results({}, named({ uk: 'Льон', en: 'Linen' }))).toContain('>Без перекладу: RU<');
    expect(results({}, named(all))).not.toContain('Без перекладу:');
    expect(results({}, named({ uk: 'Льон' }), ['uk', 'en'])).toContain('>Без перекладу: EN<');
    expect(results({}, named({ uk: 'Льон' }), ['uk'])).not.toContain('Без перекладу:');
    // Staff look for it, to translate before it is turned on.
    const searched = results({ untranslated: 'ru' }, named({ uk: 'Льон' }), ['uk']);
    expect(searched).toContain('>Без перекладу: RU<');
  });

  it('keeps the filters on the next page', () => {
    const shown = results({ q: 'льон', status: 'draft' }, page([FABRIC], 'next'));
    expect(shown).toContain(
      productsHref({ q: 'льон', status: 'draft', cursor: 'next' }).replaceAll('&', '&amp;'),
    );
  });

  it('says why there is nothing', () => {
    expect(results({}, page([]))).toContain(messages.Products.empty);
    expect(results({ q: 'х' }, page([]))).toContain(messages.Products.notFound);
    expect(results({ cursor: 'a' }, page([]))).toContain(messages.Products.noMore);
    expect(results({}, { ok: false, error: { status: 503, code: 'unavailable' } })).toContain(
      messages.Products.unavailable,
    );
  });
});

it('ProductFilters offers every category and status, with the chosen ones selected', () => {
  const view = { category: CATEGORY, status: 'draft' } as const;
  const shown = html(createElement(ProductFilters, { view, categories }));
  expect(shown).toContain(`<input type="hidden" name="category" value="${CATEGORY}"/>`);
  expect(shown).toContain('<input type="hidden" name="status" value="draft"/>');
  // The chosen names are on the page before any script has run.
  expect(shown).toContain('Льон');
  expect(shown).toContain('Чернетка');
  expect(shown).toContain(messages.Products.reset);
  expect(html(createElement(ProductFilters, { view: {}, categories }))).not.toContain(
    messages.Products.reset,
  );
});
