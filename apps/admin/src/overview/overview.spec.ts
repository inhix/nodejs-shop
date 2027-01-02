import type { AdminOverview, OverviewVariant } from '@shop/contracts';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import messages from '../../messages/uk.json';
import { Overview } from './overview';

const NOTHING: AdminOverview = {
  orders: { paid: 0, confirmed: 0 },
  waybills: { none: 0, ready: 0, attention: 0 },
  problems: {
    refunded_outside: 0,
    transfer_due: 0,
    refund_refused: 0,
    refund_unconfirmed: 0,
    excess_payment: 0,
    receipt_failed: 0,
  },
  stock: { low: { count: 0, items: [] }, soldOut: { count: 0, items: [] } },
  today: null,
};

const LINEN: OverviewVariant = {
  productId: '01937a5e-0000-7000-8000-000000000001',
  productName: 'Льон',
  sku: 'LEN-1',
  attributes: { Колір: 'Синій' },
  measure: 'length',
  available: 12,
  waiting: 0,
};

/** The page's text, with spaces between its parts, and where its links go. */
function show(overview: Partial<AdminOverview>, requests: number | null = 3) {
  const html = renderToStaticMarkup(
    createElement(NextIntlClientProvider, {
      locale: 'uk',
      messages,
      children: createElement(Overview, { overview: { ...NOTHING, ...overview }, requests }),
    }),
  );
  return {
    text: html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '),
    links: [...html.matchAll(/href="([^"]+)"/g)].map((match) =>
      (match[1] ?? '').replaceAll('&amp;', '&'),
    ),
  };
}

describe('Overview', () => {
  it('says so when nothing is wrong, and keeps the ways into the work', () => {
    const { text, links } = show({});
    expect(text).toContain(messages.Overview.problems.none);
    expect(text).toContain(messages.Overview.stock.none);
    expect(links).toEqual([
      '/orders?status=paid',
      '/orders?status=confirmed',
      '/waybills',
      '/waybills?view=ready',
      '/requests',
    ]);
  });

  it('shows how many requests nobody has taken, and the rest also when they cannot be counted', () => {
    const counted = show({}).text;
    expect(counted).toContain(`3 ${messages.Overview.work.requests}`);
    const unknown = show({}, null).text;
    expect(unknown).toContain(`– ${messages.Overview.work.requests}`);
  });

  it('links each problem to its list, and leaves out those that are not there', () => {
    const { text, links } = show({
      waybills: { none: 0, ready: 0, attention: 2 },
      problems: { ...NOTHING.problems, refund_refused: 1, receipt_failed: 3 },
    });
    expect(links.slice(5)).toEqual([
      '/attention',
      '/waybills?view=attention',
      '/orders?view=all&problem=refund_refused',
      '/orders?view=all&problem=receipt_failed',
    ]);
    expect(text).toContain(messages.Overview.problems.refund_refused.title);
    expect(text).not.toContain(messages.Overview.problems.excess_payment.title);
    expect(text).not.toContain(messages.Overview.problems.none);
  });

  it('names what runs out in metres and pieces, and how many more there are', () => {
    const { text, links } = show({
      stock: {
        low: { count: 1, items: [LINEN] },
        soldOut: {
          count: 5,
          items: [
            { ...LINEN, sku: 'BTN', measure: 'piece', available: 0, attributes: {}, waiting: 3 },
          ],
        },
      },
    });
    expect(text).toContain('Менше 3 метрів: 1');
    expect(text).toContain('Льон, Синій LEN-1 1,2 м');
    expect(text).toContain('Закінчилися: 5');
    expect(text).toContain('Льон BTN 0 шт. Чекають 3 людини');
    expect(text).toContain('І ще 4.');
    expect(links).toContain(`/products/${LINEN.productId}`);
  });

  it("shows today's sales only when the API gives them", () => {
    expect(show({}).text).not.toContain(messages.Overview.today.title);
    const today = { orders: 2, amount: { amount: 126_050, currency: 'UAH' } };
    expect(show({ today }).text).toMatch(/Продажі сьогодні 1\s260,50\s₴ 2 замовлення, без/);
  });
});
