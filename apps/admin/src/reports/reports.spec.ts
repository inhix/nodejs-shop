import type { SalesReport as Report } from '@shop/contracts';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import messages from '../../messages/uk.json';
import { axisMax } from './chart-scale';
import { dayName } from './day-name';
import { parsePeriod, reportsHref } from './period';
import { SalesReport } from './sales-report';

const uah = (amount: number) => ({ amount, currency: 'UAH' });
const ID = '01937a5e-0000-7000-8000-000000000001';

const REPORT: Report = {
  total: { orders: 3, amount: uah(126_050) },
  days: [
    { day: '2026-12-22', orders: 2, amount: uah(100_000) },
    { day: '2026-12-23', orders: 0, amount: uah(0) },
    { day: '2026-12-24', orders: 1, amount: uah(26_050) },
  ],
  products: [
    { productId: ID, name: 'Льон', measure: 'length', quantity: 13, amount: uah(65_000) },
    { productId: null, name: 'Ґудзик', measure: 'piece', quantity: 4, amount: uah(2_000) },
  ],
};

function show(report: Report) {
  const html = renderToStaticMarkup(
    createElement(NextIntlClientProvider, {
      locale: 'uk',
      messages,
      children: createElement(SalesReport, { report }),
    }),
  );
  return { html, text: html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ') };
}

describe('the period', () => {
  it('is 30 days unless the address says 7 or 90', () => {
    expect(parsePeriod({})).toBe('30');
    expect(parsePeriod({ days: '365' })).toBe('30');
    expect(parsePeriod({ days: ['7', '90'] })).toBe('30');
    for (const period of ['7', '30', '90'] as const) {
      const { searchParams } = new URL(reportsHref(period), 'http://admin.test');
      expect(parsePeriod(Object.fromEntries(searchParams))).toBe(period);
    }
  });
});

describe('axisMax', () => {
  it.each([
    [0, 1_000],
    [99_000, 100_000],
    [100_000, 100_000],
    [100_100, 200_000],
    [250_000, 300_000],
    [810_000, 1_000_000],
  ])('ends the axis for %i kopiykas at %i', (largest, max) => {
    expect(axisMax(largest)).toBe(max);
  });
});

describe('dayName', () => {
  it('is the day itself, in any time zone', () => {
    expect(dayName('2026-12-01', 'uk')).toBe('1 груд.');
    expect(dayName('2026-12-01', 'ru')).toBe('1 дек.');
  });
});

describe('SalesReport', () => {
  it('adds the period up and lists every day, the newest first', () => {
    const { text } = show(REPORT);
    expect(text).toMatch(/1\s260,50\s₴ 3 замовлення/);
    const table = text.slice(text.indexOf('Таблиця за днями'));
    expect(table).toMatch(/24 груд\. 1 260,50\s₴ 23 груд\. 0 0,00\s₴ 22 груд\. 2 1\s000,00\s₴/);
  });

  it('draws a bar as high as its share of the axis, and nothing for a quiet day', () => {
    const { html } = show(REPORT);
    expect([...html.matchAll(/height:([\d.]+)%/g)].map((match) => match[1])).toEqual([
      '85.00',
      '0.00',
      '22.14',
    ]);
  });

  it('names the best sellers in metres and pieces, linking those that still exist', () => {
    const { html, text } = show(REPORT);
    expect(text).toMatch(/Льон 1,3 м 650,00\s₴/);
    expect(text).toMatch(/Ґудзик \(видалено\) 4 шт\. 20,00\s₴/);
    expect([...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1])).toEqual([
      `/products/${ID}`,
    ]);
  });

  it('says so when nothing was sold', () => {
    const none = { ...REPORT, total: { orders: 0, amount: uah(0) }, products: [] };
    expect(show(none).text.trim()).toBe(messages.Reports.empty);
  });
});
