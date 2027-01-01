import type { HomeText, ProductSummary } from '@shop/contracts';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

import messages from '../../messages/uk.json';
import { ProductGrid } from '../catalog/product-grid';
import { HomeHero } from '../home/home-hero';

vi.mock('server-only', () => ({}));
vi.mock('../i18n/navigation', () => ({
  Link: ({ children }: { children: ReactNode }) => createElement('a', null, children),
}));

const products = Array.from({ length: 6 }, (_, index) => ({
  id: String(index),
  slug: `satyn-${String(index)}`,
  name: 'Сатин',
  languages: ['uk'],
  measure: 'length',
  priceFrom: { amount: 50_000, currency: 'UAH' },
  sale: null,
  image: { url: `https://media.shop.example/${String(index)}.jpg`, alt: null, copies: [] },
  inStock: true,
  composition: [],
  widthCm: null,
  swatches: [],
})) as unknown as ProductSummary[];

const fact = { title: '', text: '', short: '', shortText: '' };
const text = {
  label: '',
  title: '',
  intro: '',
  facts: { cut: fact, sample: fact, delivery: fact },
} as unknown as HomeText;

/** How each photo loads, in the order of the page. */
function loading(page: ReactNode): (string | undefined)[] {
  const html = renderToStaticMarkup(
    createElement(NextIntlClientProvider, {
      locale: 'uk',
      timeZone: 'Europe/Kyiv',
      messages,
      children: page,
    }),
  );
  return [...html.matchAll(/<img [^>]*loading="(\w+)"/g)].map((match) => match[1]);
}

const FIRST_FOUR = ['eager', 'eager', 'eager', 'eager', 'lazy', 'lazy'];

it('loads the first photos of the home page at once, the others when they are near (#795)', () => {
  const hero = createElement(HomeHero, {
    newest: products,
    text,
    lang: undefined,
    printing: false,
  });
  expect(loading(hero)).toEqual(FIRST_FOUR);
});

it('does the same in a product list', () => {
  const initial = { items: products, nextCursor: null, total: products.length };
  const grid = createElement(ProductGrid, {
    initial,
    path: '/catalog',
    query: { url: {}, api: {} },
  });
  expect(loading(grid)).toEqual(FIRST_FOUR);
});
