import type { ProductSummary } from '@shop/contracts';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

import messages from '../../messages/uk.json';
import { CaptionCard } from './caption-card';

vi.mock('server-only', () => ({}));
vi.mock('../i18n/navigation', () => ({
  Link: (props: Record<string, unknown>) => createElement('a', props),
}));

const product = (inStock: boolean) =>
  ({
    id: '0193b6d0-0000-7000-8000-000000000001',
    slug: 'satyn',
    name: 'Сатин',
    languages: ['uk'],
    measure: 'length',
    priceFrom: { amount: 50_000, currency: 'UAH' },
    image: null,
    inStock,
  }) as unknown as ProductSummary;

const render = (inStock: boolean) =>
  renderToStaticMarkup(
    createElement(NextIntlClientProvider, {
      locale: 'uk',
      timeZone: 'Europe/Kyiv',
      messages,
      children: createElement(CaptionCard, { product: product(inStock) }),
    }),
  );

it('says that a product is sold out: on the photo, and to screen readers after the price (#777)', () => {
  const html = render(false);
  expect(html).toMatch(/aria-hidden="true"[^>]*>Немає в наявності</);
  expect(html).toMatch(/<span class="sr-only">Немає в наявності<\/span><\/span><\/a>$/);
  // Holds the hidden words: without it the phone's front page scrolls sideways (#778).
  expect(html).toMatch(/^<a [^>]*class="[^"]*\brelative\b/);
  expect(render(true)).not.toContain('Немає в наявності');
});
