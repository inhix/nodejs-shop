import { describe, expect, it } from 'vitest';

import { checkoutSession, wayBack } from './checkout-session';

const order = { id: '0193b6d0-0000-7000-8000-000000000001', number: 100001 };

describe('checkoutSession', () => {
  it('knows a session the API refused while the page was made (#430 P15)', () => {
    expect(checkoutSession('token', 'token')).toBe('active');
    expect(checkoutSession('token', undefined)).toBe('ended');
    expect(checkoutSession(undefined, undefined)).toBe('guest');
    // As the cookie reads after an action has cleared it.
    expect(checkoutSession('', undefined)).toBe('guest');
  });
});

describe('wayBack', () => {
  it('offers signing in again when the session ended before or during checkout', () => {
    expect(wayBack('active', 'guest', null)).toBe('signIn');
    expect(wayBack('active', 'ended', null)).toBe('signIn');
    expect(wayBack('ended', 'ended', null)).toBe('signIn');
    // An older guest order of this browser does not hide the reason.
    expect(wayBack('active', 'guest', order)).toBe('signIn');
  });

  it('otherwise goes to the unpaid order, or to the cart', () => {
    expect(wayBack('active', 'active', order)).toBe('order');
    expect(wayBack('guest', 'guest', order)).toBe('order');
    expect(wayBack('guest', 'guest', null)).toBe('cart');
    expect(wayBack('active', 'active', null)).toBe('cart');
  });
});
