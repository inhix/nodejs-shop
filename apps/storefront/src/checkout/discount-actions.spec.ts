import { afterEach, describe, expect, it, vi } from 'vitest';

import { applyDiscount } from './discount-actions';

type Answer = { status: number; body?: unknown } | 'throw';

interface MockState {
  cartToken: string | undefined;
  calls: { header: Record<string, string>; body: unknown }[];
  answer: Answer;
}

const state = vi.hoisted((): MockState => ({
  cartToken: undefined,
  calls: [],
  answer: { status: 200 },
}));

vi.mock('../cart/cart-token', () => ({ getCartToken: () => Promise.resolve(state.cartToken) }));

vi.mock('../api-client', () => ({
  getApiClient: () =>
    Promise.resolve({
      POST: (
        _path: string,
        init: { params: { header: Record<string, string> }; body: unknown },
      ) => {
        state.calls.push({ header: init.params.header, body: init.body });
        const answer = state.answer;
        if (answer === 'throw') return Promise.reject(new TypeError('fetch failed'));
        const response = new Response(null, { status: answer.status });
        return Promise.resolve(
          answer.status < 400 ? { data: answer.body, response } : { error: answer.body, response },
        );
      },
    }),
}));

const money = (amount: number) => ({ amount, currency: 'UAH' });
const IDLE = { at: 0 };
const CART = 'c'.repeat(43);
const problem = (status: number, code: string, extra: object = {}) => ({
  type: 'about:blank',
  title: 'Refused',
  status,
  code,
  instance: '/store/discount-codes/check',
  ...extra,
});

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

afterEach(() => {
  state.cartToken = undefined;
  state.calls = [];
  state.answer = { status: 200 };
});

describe('applyDiscount', () => {
  it('checks the code for the guest cart, with the contacts, and returns the amounts', async () => {
    state.cartToken = CART;
    const check = {
      code: 'SUMMER10',
      subtotal: money(50_000),
      discount: money(5_000),
      total: money(45_000),
    };
    state.answer = { status: 200, body: check };

    const result = await applyDiscount(
      IDLE,
      form({ code: ' summer10 ', email: 'Olena@Example.com', phone: '067 123 45 67' }),
    );

    expect(result.applied).toEqual(check);
    expect(state.calls).toEqual([
      {
        header: { 'x-cart-token': CART },
        // Upper-cased by the contract (decision 4).
        body: { code: 'SUMMER10', email: 'olena@example.com', phone: '067 123 45 67' },
      },
    ]);
  });

  it('leaves out contacts that are empty or not an email, instead of failing', async () => {
    state.answer = {
      status: 200,
      body: { code: 'A1B2', subtotal: money(1), discount: money(1), total: money(0) },
    };

    await applyDiscount(IDLE, form({ code: 'A1B2', email: 'not-an-email', phone: '' }));

    expect(state.calls[0]?.body).toEqual({ code: 'A1B2' });
    expect(state.calls[0]?.header).toEqual({});
  });

  it('says how much the order must reach for a minimum', async () => {
    state.answer = {
      status: 409,
      body: problem(409, 'discount_code_minimum', { minOrder: money(100_000) }),
    };

    expect(await applyDiscount(IDLE, form({ code: 'BIG100' }))).toMatchObject({
      error: 'discount_code_minimum',
      minOrder: money(100_000),
    });
  });

  it.each([
    'discount_code_invalid',
    'discount_code_expired',
    'discount_code_already_used',
    'discount_code_exhausted',
  ])('passes %s on', async (code) => {
    state.answer = { status: 409, body: problem(409, code) };

    expect(await applyDiscount(IDLE, form({ code: 'SUMMER10' }))).toMatchObject({ error: code });
  });

  it('refuses a malformed code without calling the API', async () => {
    const result = await applyDiscount(IDLE, form({ code: 'no spaces!' }));

    expect(result).toMatchObject({ error: 'discount_code_invalid' });
    expect(result.applied).toBeUndefined();
    expect(state.calls).toEqual([]);
  });

  it('says so when rate-limited or unreachable', async () => {
    state.answer = { status: 429, body: problem(429, 'rate_limited') };
    expect(await applyDiscount(IDLE, form({ code: 'SUMMER10' }))).toMatchObject({
      error: 'rate_limited',
    });

    state.answer = 'throw';
    expect(await applyDiscount(IDLE, form({ code: 'SUMMER10' }))).toMatchObject({
      error: 'unavailable',
    });
  });

  it('gives a refused code back as it was typed (#430 P11)', async () => {
    expect(await applyDiscount(IDLE, form({ code: ' no spaces! ' }))).toMatchObject({
      refusedCode: 'no spaces!',
    });
    for (const answer of [
      { status: 409, body: problem(409, 'discount_code_invalid') },
      { status: 409, body: problem(409, 'discount_code_minimum', { minOrder: money(1) }) },
      { status: 200, body: {} },
      'throw',
    ] satisfies Answer[]) {
      state.answer = answer;
      expect(await applyDiscount(IDLE, form({ code: 'sumer10' }))).toMatchObject({
        refusedCode: 'sumer10',
      });
    }
  });

  it('refuses an answer of another shape', async () => {
    state.answer = { status: 200, body: { code: 'SUMMER10' } };

    expect(await applyDiscount(IDLE, form({ code: 'SUMMER10' }))).toMatchObject({
      error: 'unknown_error',
    });
  });
});
