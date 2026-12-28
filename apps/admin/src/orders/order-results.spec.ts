import { ORDER_STATUSES } from '@shop/contracts';
import type { AdminOrderList, AdminOrderSummary } from '@shop/contracts';
import type { Loaded } from '@shop/next-session/api-result';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import messages from '../../messages/uk.json';
import { listOf, ordersHref } from './list-query';
import type { OrdersView } from './list-query';
import { OrderFilters } from './order-filters';
import { OrderResults } from './order-results';
import { OrderTable } from './order-table';

const ORDER: AdminOrderSummary = {
  id: '01937a5e-0000-7000-8000-000000000001',
  number: 1042,
  status: 'paid',
  paymentMethod: 'card',
  // 00:30 on 24 December in Kyiv.
  placedAt: '2026-12-23T22:30:00.000Z',
  total: { amount: 125_050, currency: 'UAH' },
  itemCount: 3,
  hasCustomerNote: false,
  hasStaffNote: false,
  customer: { lastName: 'Коваль', firstName: 'Олена', phone: '+380501234567' },
  city: 'Київ',
  shipment: null,
};

/** The rendered HTML, with every kind of space as a plain one. */
function html(element: ReturnType<typeof createElement>): string {
  const props = { locale: 'uk' as const, messages, timeZone: 'Europe/Kyiv', children: element };
  return renderToStaticMarkup(createElement(NextIntlClientProvider, props)).replaceAll(
    /[\u00a0\u202f]|&nbsp;/g,
    ' ',
  );
}

const results = (view: OrdersView, loaded: Loaded<AdminOrderList>, allDone = false) =>
  html(createElement(OrderResults, { view, loaded, allDone }));
const page = (items: AdminOrderSummary[], nextCursor: string | null = null) =>
  ({ ok: true, data: { items, nextCursor } }) as const;

describe('OrderResults', () => {
  it('opens an order with the way back to this very list (#477 V22)', () => {
    const view = { view: 'all', status: 'paid', cursor: 'abc' } as const;
    const shown = results(view, page([ORDER]));
    const [, address] = /href="(\/orders\/[^"]+)"/.exec(shown) ?? [];
    const { searchParams } = new URL(address ?? '', 'http://admin.test');
    expect(listOf(Object.fromEntries(searchParams))).toBe(ordersHref(view));
    expect(results({ view: 'action' }, page([ORDER]))).toContain(`href="/orders/${ORDER.id}"`);
  });

  it('shows an order with Kyiv time, money and words, not codes', () => {
    const shown = results({ view: 'action' }, page([ORDER]));
    for (const text of [
      '№1042',
      `/orders/${ORDER.id}`,
      '24.12.2026, 00:30',
      'Коваль Олена',
      'tel:+380501234567',
      'Київ',
      '1 250,50 ₴',
      '3 товари',
      'Картка',
      'Оплачено',
    ]) {
      expect(shown).toContain(text);
    }
    expect(shown).not.toContain('Далі');
  });

  it('has a label for every status', () => {
    for (const status of ORDER_STATUSES) {
      expect(results({ view: 'all' }, page([{ ...ORDER, status }]))).toContain(
        messages.OrderStatus[status],
      );
    }
  });

  it('says when an old order has no pickup point', () => {
    expect(results({ view: 'all' }, page([{ ...ORDER, city: null }]))).toContain('Без відділення');
  });

  it.each([
    ['the shop has no orders', { view: 'all' }, 'empty'],
    ['nothing matches', { view: 'all', q: '1042' }, 'notFound'],
    ['the last page emptied', { view: 'all', cursor: 'abc' }, 'noMore'],
  ] as const)('says so when %s', (_case, view, message) => {
    expect(results(view, page([]))).toContain(messages.Orders[message]);
  });

  it('says "all done" only when nothing else waits either (#477 V3)', () => {
    expect(results({ view: 'action' }, page([]), true)).toContain(messages.Orders.nothingToDo);
    const shown = results({ view: 'action' }, page([]));
    expect(shown).not.toContain(messages.Orders.nothingToDo);
    expect(shown).toContain('href="/attention"');
  });

  it('says so when the API is down, without calling the list empty', () => {
    const shown = results(
      { view: 'action' },
      { ok: false, error: { status: null, code: 'unavailable' } },
    );
    expect(shown).toContain(messages.Orders.unavailable);
    expect(shown).not.toContain(messages.Orders.nothingToDo);
  });

  it('pages forward and back to the start, keeping the filters', () => {
    const first = results({ view: 'all', method: 'cod' }, page([ORDER], 'next1'));
    expect(first).toContain('/orders?view=all&amp;method=cod&amp;cursor=next1');
    expect(first).not.toContain('На початок');
    const second = results({ view: 'all', method: 'cod', cursor: 'next1' }, page([ORDER]));
    expect(second).toContain('href="/orders?view=all&amp;method=cod"');
    expect(second).not.toContain('Далі');
  });
});

describe('what is written about an order (#705)', () => {
  it.each([
    [false, false, []],
    [true, false, ['hasCustomerNote']],
    [false, true, ['hasStaffNote']],
  ] as const)('marks a customer note (%s) and a staff note (%s)', (customer, staff, marks) => {
    const orders = [{ ...ORDER, hasCustomerNote: customer, hasStaffNote: staff }];
    const page = html(createElement(OrderTable, { orders }));
    const found = (['hasCustomerNote', 'hasStaffNote'] as const).filter((mark) =>
      page.includes(messages.Orders[mark]),
    );
    expect(found).toEqual(marks);
  });
});

describe('OrderFilters', () => {
  it('keeps what was chosen, marks the view, and can be reset', () => {
    const shown = html(
      createElement(OrderFilters, {
        view: { view: 'all', status: 'shipped', q: '1042', from: '2026-12-01' },
      }),
    );
    expect(shown).toContain('value="1042"');
    expect(shown).toContain('value="2026-12-01"');
    expect(shown).toContain('<input type="hidden" name="status" value="shipped"/>');
    expect(/<a[^>]*aria-current="page"[^>]*>([^<]*)</.exec(shown)?.[1]).toBe('Усі');
    expect(shown).toContain('Скинути');
  });

  it('has nothing to reset when nothing is chosen', () => {
    expect(html(createElement(OrderFilters, { view: { view: 'action' } }))).not.toContain(
      'Скинути',
    );
  });
});
