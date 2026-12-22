import { describe, expect, it } from 'vitest';

import { MAX_REMEMBERED_ORDERS, parseOrdersCookie, rememberOrder, tokenFor } from './order-cookie';

const id = (n: number) => `0193b6d0-0000-7000-8000-${String(n).padStart(12, '0')}`;
const token = (n: number) => String(n % 10).repeat(43);

describe('the guest orders cookie', () => {
  it('remembers an order with a token, httpOnly __Host- for 30 days', () => {
    const write = rememberOrder(undefined, { orderId: id(1), token: token(1) });

    expect(write).toEqual({
      name: '__Host-orders',
      value: `${id(1)}.${token(1)}`,
      options: { httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: 30 * 86_400 },
    });
    expect(tokenFor(write.value, id(1))).toBe(token(1));
    expect(tokenFor(write.value, id(2))).toBeUndefined();
  });

  it('keeps the newest 10, dropping the oldest', () => {
    let value: string | undefined;
    for (let n = 1; n <= MAX_REMEMBERED_ORDERS + 2; n += 1) {
      value = rememberOrder(value, { orderId: id(n), token: token(n) }).value;
    }

    // The stored value itself holds 10, so the cookie never grows.
    expect(value?.split(',')).toHaveLength(MAX_REMEMBERED_ORDERS);
    const kept = parseOrdersCookie(value).map((order) => order.orderId);
    expect(kept).toHaveLength(10);
    expect(kept[0]).toBe(id(3));
    expect(kept.at(-1)).toBe(id(12));
  });

  it('moves an order remembered again to the newest, without a duplicate', () => {
    const first = rememberOrder(undefined, { orderId: id(1), token: token(1) }).value;
    const second = rememberOrder(first, { orderId: id(2), token: token(2) }).value;

    const again = rememberOrder(second, { orderId: id(1), token: token(1) }).value;

    expect(parseOrdersCookie(again).map((order) => order.orderId)).toEqual([id(2), id(1)]);
  });

  it('skips malformed pairs instead of failing', () => {
    const value = [
      `${id(1)}.${token(1)}`,
      'not-a-pair',
      `${id(2)}.short`,
      `nope.${token(3)}`,
      `${id(4)}.${token(4)}.extra`,
      `${id(5)}.${token(5)}`,
    ].join(',');

    expect(parseOrdersCookie(value).map((order) => order.orderId)).toEqual([id(1), id(5)]);
    expect(parseOrdersCookie('')).toEqual([]);
    expect(parseOrdersCookie(undefined)).toEqual([]);
  });
});
