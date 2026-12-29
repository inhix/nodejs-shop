import { createDiscountCodeRequestSchema } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import { transition } from '../../orders/order-state-machine.js';
import type { OrderState } from '../../orders/order-state-machine.js';
import { makeOrders } from './make-orders.js';
import { makeShop } from './make-shop.js';
import { CUSTOMERS, discountCodes, USED_UP_CODE } from './shop-texts.js';

const NOW = new Date('2026-12-29T00:10:00Z');
const shop = makeShop({ count: 300, today: '2026-12-29' });
const orders = makeOrders(shop, NOW);

const endOf = ({ steps }: (typeof orders)[number]) => {
  let state: OrderState = {
    status: 'confirmed',
    paymentMethod: 'cod',
    totalAmount: 1,
    currency: 'UAH',
  };
  for (const { event: type, actor } of steps) {
    const result = transition(state, { type, actor });
    if (!result.ok) throw new Error(`${state.status} refused ${type}`);
    state = { ...state, status: result.to };
  }
  return state.status;
};

describe('makeOrders', () => {
  it('makes the same 40 orders every time', () => {
    expect(orders).toHaveLength(40);
    expect(makeOrders(shop, NOW)).toEqual(orders);
  });

  it('has orders in every status a cash-on-delivery order can have', () => {
    expect(new Set(orders.map(endOf))).toEqual(
      new Set([
        'confirmed',
        'fulfilling',
        'shipped',
        'delivered',
        'completed',
        'cancelled',
        'returned',
      ]),
    );
  });

  // Also just after midnight, when "yesterday" is a few hours ago.
  it.each(['2026-12-29T00:10:00Z', '2026-12-29T12:00:00Z', '2026-12-29T23:50:00Z'])(
    'puts everything in order and in the past at %s',
    (at) => {
      const now = new Date(at);
      const placed = makeOrders(shop, now);
      const times = placed.map(({ placedAt }) => placedAt.getTime());
      expect(times).toEqual(times.toSorted((a, b) => a - b));
      for (const { placedAt, steps } of placed) {
        const all = [placedAt, ...steps.map((step) => step.at)].map((date) => date.getTime());
        expect(all).toEqual(all.toSorted((a, b) => a - b));
        expect(new Set(all).size).toBe(all.length);
        expect(all.at(-1)).toBeLessThan(now.getTime());
      }
    },
  );

  it('sells only what is on sale, and never the last of it', () => {
    const left = new Map(
      shop.products
        .filter(({ request }) => request.status === 'active')
        .flatMap(({ request, stock }) =>
          request.variants.map(({ sku }, at) => [sku, stock[at] ?? 0] as const),
        ),
    );
    for (const { sku, quantity } of orders.flatMap(({ lines }) => lines))
      left.set(sku, (left.get(sku) ?? 0) - quantity);
    const sold = new Set(orders.flatMap(({ lines }) => lines.map(({ sku }) => sku)));
    for (const sku of sold) expect(left.get(sku)).toBeGreaterThan(0);
  });

  it('gives a code to a customer once, and leaves some customers without orders', () => {
    const uses = orders.flatMap(({ code, customer }) =>
      code === undefined ? [] : [`${code} ${customer.email}`],
    );
    expect(new Set(uses).size).toBe(uses.length);
    expect(uses.filter((use) => use.startsWith(USED_UP_CODE))).toHaveLength(3);
    const buyers = new Set(orders.map(({ customer }) => customer.email));
    expect(CUSTOMERS.filter(({ email }) => !buyers.has(email))).toHaveLength(2);
    expect(orders.some(({ guest }) => guest)).toBe(true);
  });

  it('manages with a shop that has nothing in stock', () => {
    const empty = { ...shop, products: shop.products.map((p) => ({ ...p, stock: [] })) };
    expect(makeOrders(empty, NOW)).toEqual([]);
  });
});

describe('discountCodes', () => {
  it('has codes the admin would accept', () => {
    for (const code of discountCodes(NOW))
      expect(createDiscountCodeRequestSchema.parse(code)).toEqual(code);
  });
});
