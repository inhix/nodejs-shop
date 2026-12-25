import { afterEach, describe, expect, it, vi } from 'vitest';

import { getCart } from './load-cart';

const TOKEN = 'c'.repeat(43);

const state = vi.hoisted(() => ({
  token: undefined as string | undefined,
  session: undefined as string | undefined,
  calls: [] as { path: string; params: unknown }[],
}));
vi.mock('./cart-token', () => ({ getCartToken: () => Promise.resolve(state.token) }));
vi.mock('@shop/next-session/session', () => ({
  getSessionToken: () => Promise.resolve(state.session),
}));
vi.mock('../api-client', () => ({
  getApiClient: () =>
    Promise.resolve({
      GET: (path: string, init: { params: unknown }) => {
        state.calls.push({ path, params: init.params });
        const data = { lines: [], subtotal: { amount: 700, currency: 'UAH' } };
        return Promise.resolve({ data, response: new Response(null, { status: 200 }) });
      },
    }),
}));

afterEach(() => {
  state.token = undefined;
  state.session = undefined;
  state.calls = [];
});

describe('getCart', () => {
  it("asks for a signed-in customer's cart, which needs no cart token (TP10 of #430)", async () => {
    state.session = 'session';

    expect(await getCart('uk')).toMatchObject({ ok: true, data: { subtotal: { amount: 700 } } });
    expect(state.calls).toEqual([
      { path: '/store/cart', params: { query: { locale: 'uk' }, header: {} } },
    ]);
  });

  it("asks for a guest's cart by its token, with names in the page's language", async () => {
    state.token = TOKEN;

    await getCart('en');
    expect(state.calls).toEqual([
      {
        path: '/store/cart',
        params: { query: { locale: 'en' }, header: { 'x-cart-token': TOKEN } },
      },
    ]);
  });

  it('is empty for a visitor with neither, without asking the API', async () => {
    expect(await getCart('uk')).toMatchObject({ ok: true, data: { lines: [] } });
    expect(state.calls).toEqual([]);
  });
});
