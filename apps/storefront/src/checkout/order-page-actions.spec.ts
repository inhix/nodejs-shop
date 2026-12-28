import { afterEach, describe, expect, it, vi } from 'vitest';

import type * as OrderAccess from './order-access';
import { buyAgain, cancelOrder, openOrderFromLink, switchToCod } from './order-page-actions';

interface Answer {
  status: number;
  body?: unknown;
}

interface Call {
  method: string;
  path: string;
  header: Record<string, string>;
  body: unknown;
}

interface MockState {
  cookies: Map<string, string>;
  sets: { name: string; value: string }[];
  calls: Call[];
  /** What was counted for the reports (#676). */
  steps: string[];
  /** Answers in order, per method and path; the last one repeats. */
  answers: Map<string, Answer[]>;
  session: string | undefined;
  order: unknown;
}

const state = vi.hoisted((): MockState => ({
  cookies: new Map(),
  sets: [],
  calls: [],
  steps: [],
  answers: new Map(),
  session: undefined,
  order: null,
}));

vi.mock('next/headers', () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => {
        const value = state.cookies.get(name);
        return value === undefined ? undefined : { name, value };
      },
      set: (name: string, value: string) => {
        state.sets.push({ name, value });
      },
    }),
}));

class Redirected extends Error {
  constructor(readonly target: unknown) {
    super('NEXT_REDIRECT');
  }
}
vi.mock('../i18n/navigation', () => ({
  redirect: (target: unknown) => {
    throw new Redirected(target);
  },
}));

vi.mock('@shop/next-session/session', () => ({
  getSessionToken: () => Promise.resolve(state.session),
}));

// Only the order lookup: `orderTokenFromCookie` reads the mocked cookies for real.
vi.mock('./order-access', async (original) => ({
  ...(await original<typeof OrderAccess>()),
  getOrder: () => Promise.resolve(state.order),
}));

function answer(
  method: string,
  path: string,
  init: { params?: { header?: Record<string, string> }; body?: unknown },
) {
  state.calls.push({ method, path, header: init.params?.header ?? {}, body: init.body });
  const queue = state.answers.get(`${method} ${path}`) ?? [{ status: 500, body: {} }];
  const next = (queue.length > 1 ? queue.shift() : queue[0]) ?? { status: 500, body: {} };
  const response = new Response(null, { status: next.status });
  return Promise.resolve(
    next.status < 400 ? { data: next.body, response } : { error: next.body, response },
  );
}

vi.mock('../analytics/count-step', () => ({
  countStep: (step: string) => {
    state.steps.push(step);
    return Promise.resolve();
  },
}));

vi.mock('../api-client', () => ({
  getApiClient: () =>
    Promise.resolve({
      GET: (path: string, init: { params?: { header?: Record<string, string> } }) =>
        answer('GET', path, init),
      POST: (
        path: string,
        init: { params?: { header?: Record<string, string> }; body?: unknown },
      ) => answer('POST', path, init),
    }),
}));

const ID = '0193b6d0-0000-7000-8000-000000000001';
const ORDER_TOKEN = 'o'.repeat(43);
const CART_TOKEN = 'c'.repeat(43);
const NEW_CART_TOKEN = 'n'.repeat(43);
const IDLE = { at: 0 };
const money = (amount: number) => ({ amount, currency: 'UAH' });
const VARIANTS = ['0193b6d0-0000-7000-8000-000000000002', '0193b6d0-0000-7000-8000-000000000003'];

const order = (status = 'pending_payment') => ({
  id: ID,
  number: 100001,
  status,
  paymentMethod: 'card',
  placedAt: '2026-12-22T10:00:00.000Z',
  paymentDueAt: null,
  items: VARIANTS.map((variantId, index) => ({
    kind: 'product',
    variantId,
    name: 'Кеди',
    sku: `SKU-${String(index)}`,
    attributes: {},
    unitPrice: money(10_000),
    measure: 'piece',
    pricePerMetre: null,
    quantity: index + 1,
    lineTotal: money(10_000 * (index + 1)),
  })),
  subtotal: money(30_000),
  discount: money(0),
  shipping: money(0),
  total: money(30_000),
  delivery: null,
  payment: { state: 'not_started' },
  customerNote: null,
  timeline: [{ status: 'pending_payment', at: '2026-12-22T10:00:00.000Z' }],
});

function cart(lines: number, cartToken?: string) {
  return {
    lines: VARIANTS.slice(0, lines).map((variantId, index) => ({
      kind: 'product',
      variantId,
      productId: '0193b6d0-0000-7000-8000-000000000009',
      productSlug: 'kedy',
      name: 'Кеди',
      sku: `SKU-${String(index)}`,
      attributes: {},
      image: null,
      quantity: index + 1,
      unitPrice: money(10_000),
      measure: 'piece',
      minQuantity: 1,
      quantityStep: 1,
      pricePerMetre: null,
      lineTotal: money(10_000 * (index + 1)),
      status: 'ok',
    })),
    subtotal: money(0),
    ...(cartToken === undefined ? {} : { cartToken }),
  };
}

const problem = (status: number, code: string) => ({
  type: 'about:blank',
  title: 'Refused',
  status,
  code,
  instance: '/store/orders',
});

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries({ orderId: ID, locale: 'uk', ...fields })) {
    data.set(name, value);
  }
  return data;
}

async function redirectOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    if (error instanceof Redirected) return error.target;
    throw error;
  }
  throw new Error('no redirect');
}

afterEach(() => {
  state.cookies = new Map();
  state.sets = [];
  state.calls = [];
  state.steps = [];
  state.answers = new Map();
  state.session = undefined;
  state.order = null;
});

describe('openOrderFromLink', () => {
  it('keeps the token once the API opens the order with it', async () => {
    state.answers.set('GET /store/orders/{id}', [{ status: 200, body: order() }]);

    expect(await openOrderFromLink(ID, ORDER_TOKEN)).toBe('opened');

    expect(state.calls[0]?.header).toEqual({ 'x-order-token': ORDER_TOKEN });
    expect(state.sets).toHaveLength(1);
    expect(state.sets[0]?.name).toBe('__Host-orders');
    expect(state.sets[0]?.value).toContain(`${ID}.${ORDER_TOKEN}`);
  });

  it("keeps the browser's earlier guest orders beside the opened one (TP8 of #430)", async () => {
    const earlier = `0193b6d0-0000-7000-8000-0000000000ee.${'e'.repeat(43)}`;
    state.cookies.set('__Host-orders', earlier);
    state.answers.set('GET /store/orders/{id}', [{ status: 200, body: order() }]);

    await openOrderFromLink(ID, ORDER_TOKEN);

    expect(state.sets[0]?.value).toBe(`${earlier},${ID}.${ORDER_TOKEN}`);
  });

  it('keeps nothing when the API refuses the token', async () => {
    state.answers.set('GET /store/orders/{id}', [{ status: 404, body: problem(404, 'not_found') }]);

    expect(await openOrderFromLink(ID, ORDER_TOKEN)).toBe('refused');
    expect(state.sets).toEqual([]);
  });

  it.each([
    [503, 'database_busy'],
    [429, 'rate_limited'],
  ])('does not call the link wrong when the API cannot say (%i, #430 P7)', async (status, code) => {
    state.answers.set('GET /store/orders/{id}', [{ status, body: problem(status, code) }]);

    expect(await openOrderFromLink(ID, ORDER_TOKEN)).toBe('unavailable');
    expect(state.sets).toEqual([]);
  });

  it('never calls the API with a malformed id or token', async () => {
    expect(await openOrderFromLink('not-an-id', ORDER_TOKEN)).toBe('refused');
    expect(await openOrderFromLink(ID, 'short')).toBe('refused');
    expect(await openOrderFromLink(ID, 42)).toBe('refused');
    expect(state.calls).toEqual([]);
  });
});

describe('cancelOrder', () => {
  it('asks first, without calling the API', async () => {
    expect(await cancelOrder(IDLE, form({}))).toMatchObject({ confirmCancel: true });
    expect(state.calls).toEqual([]);
  });

  it('takes the question back on "Ні", without calling the API (#430 P6)', async () => {
    const asked = await cancelOrder(IDLE, form({}));
    const answer = await cancelOrder(asked, form({ step: 'back' }));
    expect(answer).toEqual({ at: expect.any(Number) as number });
    expect(state.calls).toEqual([]);
  });

  it('cancels on the confirmation, with the token this browser kept, and shows the order', async () => {
    state.cookies.set('__Host-orders', `${ID}.${ORDER_TOKEN}`);
    state.answers.set('POST /store/orders/{id}/cancel', [
      { status: 200, body: order('cancelled') },
    ]);

    expect(
      await redirectOf(() => cancelOrder(IDLE, form({ step: 'confirm', locale: 'en' }))),
    ).toEqual({
      href: `/orders/${ID}`,
      locale: 'en',
    });
    expect(state.calls[0]?.header).toEqual({ 'x-order-token': ORDER_TOKEN });
  });

  it('sends the guest token for a signed-in customer too', async () => {
    state.session = 'session';
    state.cookies.set('__Host-orders', `${ID}.${ORDER_TOKEN}`);
    state.answers.set('POST /store/orders/{id}/cancel', [
      { status: 200, body: order('cancelled') },
    ]);

    await redirectOf(() => cancelOrder(IDLE, form({ step: 'confirm' })));

    expect(state.calls[0]?.header).toEqual({ 'x-order-token': ORDER_TOKEN });
  });

  it('passes the refusal on', async () => {
    state.answers.set('POST /store/orders/{id}/cancel', [
      { status: 409, body: problem(409, 'payment_in_progress') },
    ]);

    expect(await cancelOrder(IDLE, form({ step: 'confirm' }))).toMatchObject({
      error: 'payment_in_progress',
    });
  });
});

describe('switchToCod', () => {
  it('switches and shows the order', async () => {
    state.answers.set('POST /store/orders/{id}/switch-to-cod', [
      { status: 200, body: { ...order('confirmed'), paymentMethod: 'cod' } },
    ]);

    expect(await redirectOf(() => switchToCod(IDLE, form({})))).toEqual({
      href: `/orders/${ID}`,
      locale: 'uk',
    });
    expect(state.calls[0]?.header).toEqual({});
  });

  it('passes the cash-on-delivery limit on', async () => {
    state.answers.set('POST /store/orders/{id}/switch-to-cod', [
      { status: 409, body: problem(409, 'cod_limit') },
    ]);

    expect(await switchToCod(IDLE, form({}))).toMatchObject({ error: 'cod_limit' });
  });

  it('refuses a malformed order id without calling the API', async () => {
    expect(await switchToCod(IDLE, form({ orderId: 'x' }))).toMatchObject({ error: 'not_found' });
    expect(state.calls).toEqual([]);
  });
});

describe('buyAgain', () => {
  it('adds every line with its quantity into one new guest cart, then opens the cart', async () => {
    state.order = { ok: true, data: order('cancelled') };
    state.answers.set('POST /store/cart/items', [
      { status: 200, body: cart(1, NEW_CART_TOKEN) },
      { status: 200, body: cart(2) },
    ]);

    expect(await redirectOf(() => buyAgain(IDLE, form({})))).toEqual({
      href: { pathname: '/cart', query: { from: 'reorder' } },
      locale: 'uk',
    });
    expect(state.calls.map((call) => [call.header, call.body])).toEqual([
      [{}, { variantId: VARIANTS[0], quantity: 1 }],
      // The second line goes to the cart the first add made.
      [{ 'x-cart-token': NEW_CART_TOKEN }, { variantId: VARIANTS[1], quantity: 2 }],
    ]);
    expect(state.sets.find((write) => write.name === '__Host-cart')?.value).toBe(NEW_CART_TOKEN);
    expect(state.sets.find((write) => write.name === '__Host-cart-count')?.value).toBe('3');
    expect(state.steps).toEqual(['cart']);
  });

  it('orders a sample again as a sample, not as a length of the fabric (ADR 0034)', async () => {
    const bought = order('completed');
    const [first] = bought.items;
    if (first === undefined) throw new Error('No item');
    state.order = {
      ok: true,
      data: { ...bought, items: [{ ...first, kind: 'sample', quantity: 1 }] },
    };
    state.answers.set('POST /store/cart/samples', [{ status: 200, body: cart(1, NEW_CART_TOKEN) }]);

    await redirectOf(() => buyAgain(IDLE, form({})));

    expect(state.calls.map((call) => call.body)).toEqual([{ variantId: VARIANTS[0] }]);
  });

  it('skips lines the cart refuses and says how many', async () => {
    state.cookies.set('__Host-cart', CART_TOKEN);
    state.order = { ok: true, data: order('completed') };
    state.answers.set('POST /store/cart/items', [
      { status: 409, body: problem(409, 'variant_unavailable') },
      { status: 200, body: cart(2) },
    ]);

    expect(await redirectOf(() => buyAgain(IDLE, form({})))).toEqual({
      href: { pathname: '/cart', query: { from: 'reorder', skipped: '1' } },
      locale: 'uk',
    });
    expect(state.calls.every((call) => call.header['x-cart-token'] === CART_TOKEN)).toBe(true);
  });

  it('keeps no guest cart token for a signed-in customer, even one left from before', async () => {
    state.session = 'session';
    state.cookies.set('__Host-cart', CART_TOKEN);
    state.order = { ok: true, data: order('cancelled') };
    state.answers.set('POST /store/cart/items', [{ status: 200, body: cart(2) }]);

    await redirectOf(() => buyAgain(IDLE, form({})));

    expect(state.sets.map((write) => write.name)).not.toContain('__Host-cart');
  });

  it('says so when the cart took nothing', async () => {
    state.order = { ok: true, data: order('cancelled') };
    state.answers.set('POST /store/cart/items', [
      { status: 409, body: problem(409, 'variant_unavailable') },
    ]);

    expect(await buyAgain(IDLE, form({}))).toMatchObject({ error: 'nothing_added' });
    expect(state.sets).toEqual([]);
  });

  it('counts the lines apart by why they were not added (#430 P14, #433 R8)', async () => {
    const bought = order('completed');
    const [first] = bought.items;
    state.order = {
      ok: true,
      data: { ...bought, items: [first, first, first, first, first, first] },
    };
    state.answers.set('POST /store/cart/items', [
      { status: 503, body: problem(503, 'database_busy') },
      { status: 400, body: problem(400, 'invalid_quantity') },
      { status: 409, body: problem(409, 'insufficient_stock') },
      { status: 409, body: problem(409, 'variant_unavailable') },
      { status: 400, body: problem(400, 'cart_limit') },
      { status: 200, body: cart(1) },
    ]);

    expect(await redirectOf(() => buyAgain(IDLE, form({})))).toEqual({
      href: {
        pathname: '/cart',
        query: {
          from: 'reorder',
          skipped: '1',
          stock: '1',
          length: '1',
          limit: '1',
          busy: '1',
        },
      },
      locale: 'uk',
    });
  });

  it.each([
    ['an outage', [503, 'database_busy'], [404, 'not_found'], 'database_busy'],
    ['a rate limit', [404, 'not_found'], [429, 'rate_limited'], 'rate_limited'],
    ['a length', [404, 'not_found'], [400, 'invalid_quantity'], 'invalid_quantity'],
    ['too little stock', [404, 'not_found'], [409, 'insufficient_stock'], 'insufficient_stock'],
    ['a full cart', [409, 'insufficient_stock'], [400, 'cart_limit'], 'cart_limit'],
  ] as const)('names %s when the cart took nothing', async (_case, one, two, error) => {
    state.order = { ok: true, data: order('cancelled') };
    state.answers.set(
      'POST /store/cart/items',
      [one, two].map(([status, code]) => ({ status, body: problem(status, code) })),
    );

    expect(await buyAgain(IDLE, form({}))).toMatchObject({ error });
  });

  it('refuses an order this browser cannot open', async () => {
    state.order = null;
    expect(await buyAgain(IDLE, form({}))).toMatchObject({ error: 'not_found' });
    expect(state.calls).toEqual([]);
  });
});
