import type { Locale, Money, ProductVariant } from '@shop/contracts';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import en from '../../messages/en.json';
import uk from '../../messages/uk.json';
import { AddToCartError } from '../cart/add-to-cart';
import { PurchasePanel } from './purchase-panel';

function html(element: ReturnType<typeof createElement>, locale: Locale = 'uk'): string {
  const messages = locale === 'uk' ? uk : en;
  const props = { locale, messages, timeZone: 'Europe/Kyiv', children: element };
  return renderToStaticMarkup(createElement(NextIntlClientProvider, props)).replaceAll(
    /[\u00a0\u202f]|&nbsp;/g,
    ' ',
  );
}

function variant(
  id: string,
  attributes: Record<string, string>,
  swatchHex: string | null,
  inStock = true,
): ProductVariant {
  return {
    id,
    sku: id.toUpperCase(),
    price: { amount: 50_000, currency: 'UAH' },
    measure: 'piece',
    minQuantity: 1,
    quantityStep: 1,
    pricePerMetre: null,
    sale: null,
    attributes,
    colorFamilies: [],
    swatchHex,
    inStock,
  };
}

/** The choices of one attribute, as the page's HTML for each link. */
function choices(variants: ProductVariant[], name: string, locale: Locale = 'uk'): string[] {
  const page = html(
    createElement(PurchasePanel, {
      productPath: '/product/tee',
      variants,
      requestedVariantId: null,
      locale,
      samplePrice: null,
      productName: 'Футболка',
    }),
    locale,
  );
  const nav = new RegExp(`<nav aria-label="${name}".*?</nav>`, 's').exec(page)?.[0] ?? '';
  return nav.match(/<a .*?<\/a>/gs) ?? [];
}

/** What stands between the tags. */
const text = (link = '') => Array.from(link.matchAll(/>([^<]+)/g), ([, words]) => words).join('');

describe('the sample button', () => {
  it('says beside it when a sample can be returned (#432 Q6)', () => {
    const page = (samplePrice: Money | null) =>
      html(
        createElement(PurchasePanel, {
          productPath: '/product/linen',
          variants: [variant('blue', { color: 'синій' }, '#1f3f7f')],
          requestedVariantId: null,
          locale: 'uk',
          samplePrice,
          productName: 'Льон',
        }),
      );
    expect(page({ amount: 2_500, currency: 'UAH' })).toContain(uk.Product.sample.returns);
    expect(page(null)).not.toContain(uk.Product.sample.returns);
  });
});

describe('a sale (#752)', () => {
  const page = (sale: ProductVariant['sale']) =>
    html(
      createElement(PurchasePanel, {
        productPath: '/product/tee',
        variants: [{ ...variant('tee', {}, null), sale }],
        requestedVariantId: null,
        locale: 'uk',
        samplePrice: null,
        productName: 'Футболка',
      }),
    );
  const sale = {
    oldPrice: { amount: 62_500, currency: 'UAH' },
    percent: 20,
    endsOn: '2027-01-15',
  };

  it('shows the old price crossed out, how much lower it is and the last day', () => {
    const shown = page(sale);
    expect(shown).toContain('500,00 ₴');
    expect(shown).toContain('<s>625,00 ₴</s>');
    expect(shown).toContain('Звичайна ціна:');
    expect(shown.replaceAll('<!-- -->', '')).toContain('−20%');
    expect(shown).toContain('Знижка діє до 15 січня включно');
  });

  it('shows none of it without a sale, and no "−0%"', () => {
    expect(page(null)).not.toContain('<s>');
    expect(page({ ...sale, percent: 0 })).not.toContain('−');
  });
});

describe('the option picker', () => {
  const tees = [
    variant('black-s', { color: 'чорний', size: 'S' }, '#1f1f1f'),
    variant('black-m', { color: 'чорний', size: 'M' }, '#1f1f1f'),
    variant('beige-s', { color: 'бежевий', size: 'S' }, '#cbb994', false),
  ];

  it('draws colours as squares and sizes as buttons with their text (#432 Q1)', () => {
    const colors = choices(tees, 'Колір');
    expect(colors.map(text)).toEqual(['', '']);
    expect(colors[0]).toContain('background-color:#1f1f1f');
    const sizes = choices(tees, 'Розмір');
    expect(sizes.map(text)).toEqual(['S', 'M']);
    expect(sizes.join('')).not.toContain('background-color');
  });

  it('strikes a sold-out colour out and says so in its name (#432 Q8)', () => {
    const [black, beige] = choices(tees, 'Колір');
    expect(black).toContain('aria-label="чорний"');
    expect(black).not.toContain('<svg');
    expect(beige).toContain('aria-label="бежевий, немає в наявності"');
    expect(beige).toContain('<svg aria-hidden="true"');
    expect(choices(tees, 'Colour', 'en')[1]).toContain('aria-label="бежевий, out of stock"');
  });

  it('names the choice of the variants without the attribute (#432 Q2)', () => {
    const variants = [...tees, variant('plain', { color: 'чорний' }, '#1f1f1f')];
    expect(choices(variants, 'Розмір').map(text)).toEqual(['S', 'M', 'Не вказано']);
    expect(choices(variants, 'Size', 'en').map(text)).toEqual(['S', 'M', 'Not specified']);
  });
});

describe('a refused length (#430 P12)', () => {
  const uah = (amount: number) => ({ amount, currency: 'UAH' as const });
  const length = {
    rule: { measure: 'length' as const, minQuantity: 10, quantityStep: 5 },
    unitPrice: uah(5_000),
    pricePerMetre: uah(50_000),
  };
  const message = (code: string, locale: Locale, of: typeof length | null = length) =>
    text(html(createElement(AddToCartError, { code, length: of, locale }), locale));

  it.each(['invalid_length', 'invalid_quantity'])('names the fabric’s own step: %s', (code) => {
    expect(message(code, 'uk')).toBe(
      'Довжина цієї тканини в кошику має бути від 1 м, кроком 50 см.',
    );
    expect(message(code, 'en')).toBe(
      'The length of this fabric in the cart must be from 1 m, in 50 cm steps.',
    );
  });

  it('leaves other refusals, and items without a length, their own message', () => {
    expect(message('insufficient_stock', 'uk')).toBe('Стільки немає в наявності.');
    expect(message('invalid_quantity', 'uk', null)).toBe(uk.Cart.errors.invalidLength);
  });

  it('states no step where the page does not know the fabric’s current one', () => {
    expect(uk.Cart.errors.invalidLength).not.toMatch(/\d/);
    expect(en.Cart.errors.invalidLength).not.toMatch(/\d/);
  });
});

describe('what the product page says about returns (#432 Q6)', () => {
  const shown = (measure: 'piece' | 'length', locale: Locale) =>
    html(
      createElement(PurchasePanel, {
        productPath: '/product/lon',
        variants: [{ ...variant('v1', {}, null), measure }],
        requestedVariantId: null,
        locale,
        samplePrice: null,
        productName: 'Льон',
      }),
      locale,
    );

  it.each([
    ['uk', uk],
    ['en', en],
  ] as const)('%s: promises 14 days for a piece, not for cut fabric', (locale, messages) => {
    const { returns, returnsCut } = messages.Home.facts;
    expect(shown('piece', locale)).toContain(returns.title);
    expect(shown('piece', locale)).not.toContain(returnsCut.text);
    expect(shown('length', locale)).toContain(returnsCut.text);
    expect(shown('length', locale)).not.toContain(returns.title);
  });
});
