import { adminOrderListQuerySchema, ORDER_STATUSES } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import {
  isFiltered,
  listOf,
  NEEDS_ACTION,
  ordersHref,
  parseOrdersView,
  toApiQuery,
} from './list-query';
import type { OrdersView } from './list-query';

describe('parseOrdersView', () => {
  it('opens on the orders waiting for staff', () => {
    expect(parseOrdersView({})).toEqual({ view: 'action' });
  });

  it('reads every filter', () => {
    const params = {
      view: 'all',
      status: 'shipped',
      method: 'cod',
      problem: 'refund_refused',
      from: '2026-12-01',
      to: '2026-12-24',
      q: ' 1042 ',
      cursor: 'eyJhIjoxfQ',
    };
    expect(parseOrdersView(params)).toEqual({ ...params, q: '1042' });
  });

  it('leaves out what makes no sense, and the empty fields a form sends', () => {
    expect(
      parseOrdersView({
        view: 'nope',
        status: 'lost',
        method: '',
        from: '2026-02-30',
        to: '',
        q: '   ',
        cursor: 'не курсор',
      }),
    ).toEqual({ view: 'action' });
    expect(parseOrdersView({ q: 'x'.repeat(255), status: ['paid', 'shipped'] })).toEqual({
      view: 'action',
    });
  });

  it('searches every order, even from the first view', () => {
    expect(parseOrdersView({ q: '1042' })).toEqual({ view: 'all', q: '1042' });
  });

  it('looks for money trouble among all orders', () => {
    const view = parseOrdersView({ problem: 'excess_payment' });
    expect(view).toEqual({ view: 'all', problem: 'excess_payment' });
    expect(isFiltered(view)).toBe(true);
    expect(toApiQuery(view)).toEqual({ limit: 40, problem: 'excess_payment' });
    expect(
      parseOrdersView(Object.fromEntries(new URL(ordersHref(view), 'http://a').searchParams)),
    ).toEqual(view);
    expect(parseOrdersView({ problem: 'late' })).toEqual({ view: 'action' });
  });

  it('offers the first view only its own statuses', () => {
    expect(parseOrdersView({ status: 'paid' })).toEqual({ view: 'action', status: 'paid' });
    expect(parseOrdersView({ status: 'completed' })).toEqual({ view: 'action' });
  });
});

describe('toApiQuery', () => {
  it('asks for the statuses that wait for staff', () => {
    expect(toApiQuery({ view: 'action' })).toEqual({
      limit: 40,
      status: 'paid,confirmed,fulfilling,refund_pending',
    });
    expect(toApiQuery({ view: 'action', status: 'paid' }).status).toBe('paid');
    expect(toApiQuery({ view: 'all' })).toEqual({ limit: 40 });
  });

  it('includes the whole last day, in Kyiv', () => {
    expect(toApiQuery({ view: 'all', from: '2026-12-24', to: '2026-12-24' })).toMatchObject({
      placedFrom: '2026-12-23T22:00:00.000Z',
      placedTo: '2026-12-24T22:00:00.000Z',
    });
  });

  it('is always a query the API accepts', () => {
    const full = { method: 'card', from: '2026-03-29', to: '2026-10-25', q: 'a@b.co' } as const;
    for (const view of [
      { view: 'action' },
      { view: 'action', ...full, cursor: 'abc' },
      ...ORDER_STATUSES.map((status) => ({ view: 'all' as const, status })),
    ] satisfies OrdersView[]) {
      const query = { ...toApiQuery(view), limit: '40' };
      expect(adminOrderListQuerySchema.safeParse(query).success, JSON.stringify(query)).toBe(true);
    }
  });
});

describe('ordersHref', () => {
  it('is read back as the same view', () => {
    const views: OrdersView[] = [
      { view: 'action' },
      { view: 'action', status: 'fulfilling', method: 'cod' },
      { view: 'all', q: '+380501234567', from: '2026-12-01', to: '2026-12-02', cursor: 'a-b_c' },
    ];
    for (const view of views) {
      const url = new URL(ordersHref(view), 'http://admin.test');
      expect(url.pathname).toBe('/orders');
      expect(parseOrdersView(Object.fromEntries(url.searchParams))).toEqual(view);
    }
  });
});

it('knows whether staff narrowed the list; the view and the page are not filters', () => {
  expect(isFiltered({ view: 'all', cursor: 'abc' })).toBe(false);
  expect(isFiltered({ view: 'action', method: 'cod' })).toBe(true);
});

it('waits for staff only in statuses that are not over', () => {
  expect(NEEDS_ACTION).not.toContain('completed');
  expect(NEEDS_ACTION).not.toContain('pending_payment');
});

describe('listOf', () => {
  it('leads only to the orders list, whatever the address says (#477 V22)', () => {
    expect(listOf({})).toBe('/orders');
    expect(listOf({ list: ['view=all', 'x'] })).toBe('/orders');
    expect(listOf({ list: 'https://evil.test/?view=all' })).toBe('/orders');
    expect(listOf({ list: 'view=all&q=№1042&next=//evil.test' })).toBe(
      ordersHref({ view: 'all', q: '№1042' }),
    );
  });
});
