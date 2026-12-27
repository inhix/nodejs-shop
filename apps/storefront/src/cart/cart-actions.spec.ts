import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { addSample, addToCart, changeQuantity, removeFromCart } from './cart-actions';

interface SetCall {
  name: string;
  value: string;
  options: Record<string, unknown>;
}

const state = vi.hoisted(() => ({
  cartCookie: undefined as string | undefined,
  sets: [] as SetCall[],
  session: undefined as string | undefined,
  calls: [] as { method: string; path: string; init: Record<string, unknown> }[],
  answer: undefined as unknown as { status: number; body: unknown },
  refreshed: 0,
  steps: [] as string[],
}));

vi.mock('next/cache', () => ({
  refresh: () => {
    state.refreshed += 1;
  },
}));

vi.mock('next/headers', () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) =>
        name === '__Host-cart' && state.cartCookie !== undefined
          ? { name, value: state.cartCookie }
          : undefined,
      set: (name: string, value: string, options: Record<string, unknown>) => {
        state.sets.push({ name, value, options });
      },
    }),
}));

vi.mock('@shop/next-session/session', () => ({
  getSessionToken: () => Promise.resolve(state.session),
}));

vi.mock('../analytics/count-step', () => ({
  countStep: (step: string) => {
    state.steps.push(step);
    return Promise.resolve();
  },
}));

vi.mock('../api-client', () => {
  const call = (method: string) => (path: string, init: Record<string, unknown>) => {
    state.calls.push({ method, path, init });
    const { status, body } = state.answer;
    return Promise.resolve(
      status < 400
        ? { data: body, response: new Response(null, { status }) }
        : { error: body, response: new Response(null, { status }) },
    );
  };
  return {
    getApiClient: () =>
      Promise.resolve({ POST: call('POST'), PATCH: call('PATCH'), DELETE: call('DELETE') }),
  };
});

const OLD_TOKEN = 'o'.repeat(43);
const NEW_TOKEN = 'n'.repeat(43);
const VARIANT = '0193b6d0-0000-7000-8000-000000000001';
const IDLE = { result: 'idle' } as const;

function cart(quantities: number[], cartToken?: string) {
  return {
    lines: quantities.map((quantity, index) => ({
      kind: 'product',
      variantId: `0193b6d0-0000-7000-8000-00000000000${String(index + 2)}`,
      productId: '0193b6d0-0000-7000-8000-000000000009',
      productSlug: 'sneakers',
      name: 'Кеди',
      sku: `SKU-${String(index)}`,
      attributes: {},
      image: null,
      quantity,
      unitPrice: { amount: 10_000, currency: 'UAH' },
      measure: 'piece',
      minQuantity: 1,
      quantityStep: 1,
      pricePerMetre: null,
      lineTotal: { amount: 10_000 * quantity, currency: 'UAH' },
      status: 'ok',
    })),
    subtotal: { amount: 0, currency: 'UAH' },
    ...(cartToken === undefined ? {} : { cartToken }),
  };
}

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

const written = () => Object.fromEntries(state.sets.map((set) => [set.name, set.value]));

describe('cart actions', () => {
  beforeEach(() => {
    state.answer = { status: 200, body: cart([1]) };
  });

  afterEach(() => {
    state.cartCookie = undefined;
    state.sets = [];
    state.session = undefined;
    state.calls = [];
    state.refreshed = 0;
    state.steps = [];
  });

  // #676: the second step to an order in the reports.
  it('counts what was added, a sample too, and nothing refused, changed or removed', async () => {
    await addToCart(IDLE, form({ variantId: VARIANT }));
    await addSample(IDLE, form({ variantId: VARIANT }));
    expect(state.steps).toEqual(['cart', 'cart']);

    await changeQuantity(IDLE, form({ variantId: VARIANT, quantity: '2' }));
    await removeFromCart(IDLE, form({ variantId: VARIANT }));
    state.answer = { status: 409, body: { code: 'insufficient_stock' } };
    await addToCart(IDLE, form({ variantId: VARIANT }));
    expect(state.steps).toEqual(['cart', 'cart']);
  });

  it('adds the typed length of a fabric in 10 cm steps (#374)', async () => {
    state.answer = { status: 200, body: cart([13], NEW_TOKEN) };

    const result = await addToCart(IDLE, form({ variantId: VARIANT, length: '1,3' }));

    expect(result.result).toBe('done');
    expect(state.calls).toEqual([
      {
        method: 'POST',
        path: '/store/cart/items',
        init: { params: { header: {} }, body: { variantId: VARIANT, quantity: 13 } },
      },
    ]);
  });

  it('refuses a length it cannot read, without rounding or calling the API (#374)', async () => {
    const result = await addToCart(IDLE, form({ variantId: VARIANT, length: '1,35' }));

    expect(result).toMatchObject({ result: 'error', code: 'invalid_length' });
    expect(state.calls).toEqual([]);
  });

  it('adds one of the variant, and keeps a new guest cart token httpOnly for 30 days', async () => {
    state.answer = { status: 200, body: cart([1], NEW_TOKEN) };

    const result = await addToCart(IDLE, form({ variantId: VARIANT }));

    expect(result.result).toBe('done');
    expect(state.calls).toEqual([
      {
        method: 'POST',
        path: '/store/cart/items',
        init: { params: { header: {} }, body: { variantId: VARIANT, quantity: 1 } },
      },
    ]);
    expect(state.sets).toEqual([
      {
        name: '__Host-cart',
        value: NEW_TOKEN,
        options: { httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: 2_592_000 },
      },
      {
        name: '__Host-cart-count',
        value: '1',
        options: { httpOnly: false, secure: true, sameSite: 'lax', path: '/', maxAge: 2_592_000 },
      },
    ]);
  });

  it('sends the guest token, renews it, and counts every item', async () => {
    state.cartCookie = OLD_TOKEN;
    state.answer = { status: 200, body: cart([2, 1]) };

    await addToCart(IDLE, form({ variantId: VARIANT }));

    expect(state.calls[0]?.init.params).toEqual({ header: { 'x-cart-token': OLD_TOKEN } });
    expect(written()).toEqual({ '__Host-cart': OLD_TOKEN, '__Host-cart-count': '3' });
  });

  it('replaces a token the API no longer knows with the new cart it made', async () => {
    state.cartCookie = OLD_TOKEN;
    state.answer = { status: 200, body: cart([1], NEW_TOKEN) };

    await addToCart(IDLE, form({ variantId: VARIANT }));

    expect(written()['__Host-cart']).toBe(NEW_TOKEN);
  });

  it('writes only the count for a signed-in customer', async () => {
    state.session = 's'.repeat(43);
    state.cartCookie = OLD_TOKEN;
    state.answer = { status: 200, body: cart([5]) };

    await addToCart(IDLE, form({ variantId: VARIANT }));

    expect(written()).toEqual({ '__Host-cart-count': '5' });
  });

  it('sets a quantity and removes a line by variant', async () => {
    state.cartCookie = OLD_TOKEN;

    await changeQuantity(IDLE, form({ variantId: VARIANT, quantity: '4' }));
    await removeFromCart(IDLE, form({ variantId: VARIANT }));

    expect(state.calls).toEqual([
      {
        method: 'PATCH',
        path: '/store/cart/items/{variantId}',
        init: {
          params: { path: { variantId: VARIANT }, header: { 'x-cart-token': OLD_TOKEN } },
          body: { quantity: 4 },
        },
      },
      {
        method: 'DELETE',
        path: '/store/cart/items/{variantId}',
        init: { params: { path: { variantId: VARIANT }, header: { 'x-cart-token': OLD_TOKEN } } },
      },
    ]);
  });

  it('adds and removes a sample by its own routes (ADR 0034)', async () => {
    state.cartCookie = OLD_TOKEN;
    const header = { 'x-cart-token': OLD_TOKEN };

    await addSample(IDLE, form({ variantId: VARIANT }));
    await removeFromCart(IDLE, form({ variantId: VARIANT, kind: 'sample' }));

    expect(state.calls).toEqual([
      {
        method: 'POST',
        path: '/store/cart/samples',
        init: { params: { header }, body: { variantId: VARIANT } },
      },
      {
        method: 'DELETE',
        path: '/store/cart/samples/{variantId}',
        init: { params: { path: { variantId: VARIANT }, header } },
      },
    ]);
    expect(await addSample(IDLE, form({ variantId: 'x' }))).toMatchObject({
      code: 'validation_error',
    });
  });

  it('returns the API code of a refusal and writes no cookie', async () => {
    state.cartCookie = OLD_TOKEN;
    state.answer = {
      status: 409,
      body: {
        type: 'about:blank',
        title: 'Conflict',
        status: 409,
        code: 'insufficient_stock',
        instance: '/store/cart/items',
      },
    };

    const result = await changeQuantity(IDLE, form({ variantId: VARIANT, quantity: '9' }));

    expect(result).toMatchObject({ result: 'error', code: 'insufficient_stock' });
    expect(state.sets).toEqual([]);
  });

  describe('a line removed in another tab (#430 P13)', () => {
    beforeEach(() => {
      state.answer = {
        status: 404,
        body: {
          type: 'about:blank',
          title: 'Not found',
          status: 404,
          code: 'not_found',
          instance: '/store/cart/items',
        },
      };
    });

    it('is what removing it asked for: no error, and the page shows the cart as it is', async () => {
      const result = await removeFromCart(IDLE, form({ variantId: VARIANT }));
      expect(result.result).toBe('done');
      expect(state.refreshed).toBe(1);
    });

    it('leaves the page on a quantity change; an item off sale stays, with the reason', async () => {
      const result = await changeQuantity(IDLE, form({ variantId: VARIANT, quantity: '2' }));
      expect(result).toMatchObject({ result: 'error', code: 'not_found' });
      expect(state.refreshed).toBe(1);
    });
  });

  it.each([
    ['a variant that is not a UUID', () => addToCart(IDLE, form({ variantId: 'x' }))],
    ['a quantity of 0', () => changeQuantity(IDLE, form({ variantId: VARIANT, quantity: '0' }))],
    [
      'a quantity above any line limit (100 m of fabric)',
      () => changeQuantity(IDLE, form({ variantId: VARIANT, quantity: '1001' })),
    ],
    [
      'a quantity that is not a whole number',
      () => changeQuantity(IDLE, form({ variantId: VARIANT, quantity: '1.5' })),
    ],
    ['a missing variant', () => removeFromCart(IDLE, form({}))],
  ])('refuses %s without calling the API', async (_case, run) => {
    const result = await run();

    expect(result).toMatchObject({ result: 'error', code: 'validation_error' });
    expect(state.calls).toEqual([]);
    expect(state.sets).toEqual([]);
  });

  it('never stores a token in an unexpected format', async () => {
    state.answer = { status: 200, body: cart([1], 'not-a-token') };

    const result = await addToCart(IDLE, form({ variantId: VARIANT }));

    expect(result).toMatchObject({ result: 'error', code: 'unknown_error' });
    expect(state.sets).toEqual([]);
  });
});
