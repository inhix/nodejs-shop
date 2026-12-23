import { afterEach, describe, expect, it, vi } from 'vitest';

import { latestAwaitingPayment } from './order-access';

interface MockState {
  cookie: string | undefined;
  session: string | undefined;
  calls: { path: string; header: Record<string, string>; query: unknown }[];
  answers: Map<string, { status: number; body: unknown }>;
}

const state = vi.hoisted((): MockState => ({
  cookie: undefined,
  session: undefined,
  calls: [],
  answers: new Map(),
}));

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) =>
        name === '__Host-orders' && state.cookie !== undefined
          ? { name, value: state.cookie }
          : undefined,
    }),
}));
vi.mock('@shop/next-session/session', () => ({
  getSessionToken: () => Promise.resolve(state.session),
}));
vi.mock('../api-client', () => ({
  getApiClient: () =>
    Promise.resolve({
      GET: (
        path: string,
        init: {
          params?: { path?: { id?: string }; header?: Record<string, string>; query?: unknown };
        },
      ) => {
        state.calls.push({ path, header: init.params?.header ?? {}, query: init.params?.query });
        const key = init.params?.path?.id === undefined ? path : `${path} ${init.params.path.id}`;
        const answer = state.answers.get(key) ?? { status: 500, body: {} };
        const response = new Response(null, { status: answer.status });
        return Promise.resolve(
          answer.status < 400 ? { data: answer.body, response } : { error: answer.body, response },
        );
      },
    }),
}));

const OLDER = '0193b6d0-0000-7000-8000-000000000001';
const NEWEST = '0193b6d0-0000-7000-8000-000000000002';
const token = (letter: string) => letter.repeat(43);
const money = (amount: number) => ({ amount, currency: 'UAH' });

function order(id: string, status: string, paymentMethod: 'card' | 'cod' = 'card') {
  return {
    id,
    number: id === NEWEST ? 100002 : 100001,
    status,
    paymentMethod,
    placedAt: '2026-12-22T10:00:00.000Z',
    paymentDueAt: null,
    items: [
      {
        kind: 'product',
        variantId: '0193b6d0-0000-7000-8000-000000000009',
        name: 'Кеди',
        sku: 'SKU-1',
        attributes: {},
        unitPrice: money(1),
        measure: 'piece',
        pricePerMetre: null,
        quantity: 1,
        lineTotal: money(1),
      },
    ],
    subtotal: money(1),
    discount: money(0),
    shipping: money(0),
    total: money(1),
    delivery: null,
    payment: { state: 'not_started' },
    timeline: [{ status, at: '2026-12-22T10:00:00.000Z' }],
  };
}

function summary(status: string, paymentMethod: 'card' | 'cod' = 'card') {
  return {
    id: NEWEST,
    number: 100002,
    status,
    paymentMethod,
    placedAt: '2026-12-22T10:00:00.000Z',
    total: money(1),
    itemCount: 1,
  };
}

afterEach(() => {
  state.cookie = undefined;
  state.session = undefined;
  state.calls = [];
  state.answers = new Map();
});

describe('latestAwaitingPayment', () => {
  it("finds a guest's newest order when it waits for its card payment, with its token", async () => {
    state.cookie = `${OLDER}.${token('a')},${NEWEST}.${token('b')}`;
    state.answers.set(`/store/orders/{id} ${NEWEST}`, {
      status: 200,
      body: order(NEWEST, 'pending_payment'),
    });

    expect(await latestAwaitingPayment('uk')).toEqual({ id: NEWEST, number: 100002 });
    expect(state.calls).toEqual([
      expect.objectContaining({ header: { 'x-order-token': token('b') } }),
    ]);
  });

  it('looks at the newest order only', async () => {
    state.cookie = `${OLDER}.${token('a')},${NEWEST}.${token('b')}`;
    state.answers.set(`/store/orders/{id} ${NEWEST}`, { status: 200, body: order(NEWEST, 'paid') });
    state.answers.set(`/store/orders/{id} ${OLDER}`, {
      status: 200,
      body: order(OLDER, 'pending_payment'),
    });

    expect(await latestAwaitingPayment('uk')).toBeNull();
  });

  it.each([
    ['a cash-on-delivery order', 'confirmed', 'cod'],
    ['a cancelled card order', 'cancelled', 'card'],
  ] as const)('ignores %s', async (_label, status, method) => {
    state.cookie = `${NEWEST}.${token('b')}`;
    state.answers.set(`/store/orders/{id} ${NEWEST}`, {
      status: 200,
      body: order(NEWEST, status, method),
    });

    expect(await latestAwaitingPayment('uk')).toBeNull();
  });

  it('is null with no orders kept, without asking the API, and when the API fails', async () => {
    expect(await latestAwaitingPayment('uk')).toBeNull();
    expect(state.calls).toEqual([]);

    state.cookie = `${NEWEST}.${token('b')}`;
    expect(await latestAwaitingPayment('uk')).toBeNull();
  });

  it("asks for a signed-in customer's newest order only", async () => {
    state.session = 'session';
    state.answers.set('/me/orders', {
      status: 200,
      body: { items: [summary('pending_payment')], nextCursor: null },
    });

    expect(await latestAwaitingPayment('uk')).toEqual({ id: NEWEST, number: 100002 });
    expect(state.calls).toEqual([
      expect.objectContaining({ path: '/me/orders', query: { limit: 1 } }),
    ]);

    state.answers.set('/me/orders', {
      status: 200,
      body: { items: [summary('confirmed', 'cod')], nextCursor: null },
    });
    expect(await latestAwaitingPayment('uk')).toBeNull();
  });
});
