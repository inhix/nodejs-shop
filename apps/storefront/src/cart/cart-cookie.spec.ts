import { describe, expect, it } from 'vitest';

import {
  CART_COOKIE,
  CART_COOKIE_MAX_AGE,
  CART_COUNT_COOKIE,
  cartCookies,
  cartItemCount,
  countFromCookieHeader,
} from './cart-cookie';

const TOKEN = 'a'.repeat(43);
const lines = (...quantities: number[]) => ({
  lines: quantities.map((quantity) => ({ quantity, measure: 'piece' as const })),
});

describe('cartItemCount', () => {
  it('counts a fabric line once, whatever its length (ADR 0032)', () => {
    expect(
      cartItemCount({
        lines: [
          { quantity: 2, measure: 'piece' },
          { quantity: 13, measure: 'length' },
        ],
      }),
    ).toBe(3);
  });

  it('adds up the quantities of every line', () => {
    expect(cartItemCount(lines(2, 1) as never)).toBe(3);
    expect(cartItemCount(lines() as never)).toBe(0);
  });
});

describe('cartCookies', () => {
  it('keeps a guest token in an httpOnly __Host- cookie for 30 days, and the count readable', () => {
    const [token, count] = cartCookies(TOKEN, lines(2, 1) as never);

    expect(token).toEqual({
      name: CART_COOKIE,
      value: TOKEN,
      options: { httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: 30 * 86_400 },
    });
    expect(count).toEqual({
      name: CART_COUNT_COOKIE,
      value: '3',
      options: { httpOnly: false, secure: true, sameSite: 'lax', path: '/', maxAge: 30 * 86_400 },
    });
    expect(CART_COOKIE_MAX_AGE).toBe(30 * 86_400);
  });

  it('writes only the count for a signed-in customer, whose cart follows the session', () => {
    const writes = cartCookies(undefined, lines(4) as never);

    expect(writes.map((write) => write.name)).toEqual([CART_COUNT_COOKIE]);
    expect(writes[0]?.value).toBe('4');
  });
});

describe('countFromCookieHeader', () => {
  it('reads the count among other cookies', () => {
    expect(countFromCookieHeader('theme=dark; __Host-cart-count=3; other=1')).toBe(3);
    expect(countFromCookieHeader('__Host-cart-count=0')).toBe(0);
  });

  it('answers null without the cookie or with a value that is not a plain number', () => {
    expect(countFromCookieHeader('')).toBeNull();
    expect(countFromCookieHeader('my-__Host-cart-count=3')).toBeNull();
    expect(countFromCookieHeader('__Host-cart-count=-1')).toBeNull();
    expect(countFromCookieHeader('__Host-cart-count=3abc')).toBeNull();
    expect(countFromCookieHeader('__Host-cart-count=9999999')).toBeNull();
  });
});
