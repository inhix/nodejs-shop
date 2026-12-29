import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { keepingCheckout } from './lost-order-answer';
import { payOrder, placeOrder } from './order-actions';

type Answer = { status: number; body?: unknown } | 'throw';

interface Call {
  path: string;
  header: Record<string, string>;
  body: unknown;
}

interface MockState {
  cookies: Map<string, string>;
  sets: { name: string; value: string; options: Record<string, unknown> }[];
  calls: Call[];
  /** What was counted for the reports (#676). */
  steps: string[];
  answers: Map<string, Answer>;
  session: string | undefined;
  refreshed: number;
  /** Answers of the next calls, before `answers`. */
  next: Answer[];
}

const state = vi.hoisted((): MockState => ({
  cookies: new Map(),
  sets: [],
  calls: [],
  steps: [],
  answers: new Map(),
  session: undefined,
  refreshed: 0,
  next: [],
}));

vi.mock('next/headers', () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => {
        const value = state.cookies.get(name);
        return value === undefined ? undefined : { name, value };
      },
      set: (name: string, value: string, options: Record<string, unknown>) => {
        state.sets.push({ name, value, options });
      },
    }),
}));

vi.mock('next/cache', () => ({
  refresh: () => {
    state.refreshed += 1;
  },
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
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Redirected({ external: url });
  },
  // Of `answerOr`: nothing here is a redirect of Next.js itself.
  unstable_rethrow: () => undefined,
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

vi.mock('../api-client', () => ({
  getApiClient: () =>
    Promise.resolve({
      POST: (
        path: string,
        init: { params?: { header?: Record<string, string> }; body?: unknown },
      ) => {
        state.calls.push({ path, header: init.params?.header ?? {}, body: init.body });
        const answer = state.next.shift() ?? state.answers.get(path) ?? { status: 500, body: {} };
        if (answer === 'throw') return Promise.reject(new TypeError('fetch failed'));
        const response = new Response(null, { status: answer.status });
        return Promise.resolve(
          answer.status < 400 ? { data: answer.body, response } : { error: answer.body, response },
        );
      },
    }),
}));

const ORDER = '0193b6d0-0000-7000-8000-000000000001';
const POINT = '0193b6d0-0000-7000-8000-0000000000aa';
const CART_TOKEN = 'c'.repeat(43);
const ORDER_TOKEN = 'o'.repeat(43);
const KEY = 'checkout-key-0001';
const IDLE = { at: 0, key: KEY };
const money = (amount: number) => ({ amount, currency: 'UAH' });
const placed = (paymentMethod: 'card' | 'cod', withToken = true) => ({
  orderId: ORDER,
  number: 100001,
  status: paymentMethod === 'cod' ? 'confirmed' : 'pending_payment',
  paymentMethod,
  total: money(49_000),
  ...(withToken ? { accessToken: ORDER_TOKEN } : {}),
});
const attempt = (action: object) => ({
  paymentId: '0193b6d0-0000-7000-8000-0000000000bb',
  provider: 'monobank',
  status: 'created',
  amount: money(49_000),
  expiresAt: '2026-12-21T12:25:00.000Z',
  action,
});
const problem = (status: number, code: string, extra: object = {}) => ({
  type: 'about:blank',
  title: 'Refused',
  status,
  code,
  instance: '/store/checkout',
  ...extra,
});

function form(overrides: Record<string, string> = {}): FormData {
  const fields: Record<string, string> = {
    locale: 'uk',
    idempotencyKey: KEY,
    lastName: 'Коваль',
    firstName: 'Олена',
    paternalName: '',
    email: 'olena@example.com',
    phone: '067 123 45 67',
    pickupPointId: POINT,
    payment: 'cod',
    expectedAmount: '49000',
    currency: 'UAH',
    ...overrides,
  };
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

async function redirectOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (thrown) {
    if (thrown instanceof Redirected) return thrown.target;
    throw thrown;
  }
  throw new Error('Expected a redirect');
}

const written = () => Object.fromEntries(state.sets.map((set) => [set.name, set.value]));

describe('placeOrder', () => {
  beforeEach(() => {
    state.cookies.set('__Host-cart', CART_TOKEN);
  });

  afterEach(() => {
    state.cookies.clear();
    state.sets = [];
    state.calls = [];
    state.answers.clear();
    state.session = undefined;
    state.refreshed = 0;
    state.next = [];
    state.steps = [];
  });

  it('sends the note tidied up, and shows it again after a refusal (#705)', async () => {
    state.answers.set('/store/checkout', { status: 409, body: problem(409, 'cod_limit') });

    const result = await placeOrder(IDLE, form({ customerNote: ' Одним\r\nшма\u200Bтком ' }));

    expect(state.calls[0]?.body).toMatchObject({ customerNote: 'Одним\nшматком' });
    expect(result.values).toMatchObject({ customerNote: 'Одним\nшматком' });
    await placeOrder(IDLE, form({ customerNote: '  ' }));
    expect(state.calls[1]?.body).not.toHaveProperty('customerNote');
  });

  it("places a guest's cash-on-delivery order, keeps its token, and opens the order", async () => {
    state.answers.set('/store/checkout', { status: 201, body: placed('cod') });

    const target = await redirectOf(() => placeOrder(IDLE, form()));

    expect(target).toEqual({ href: `/orders/${ORDER}`, locale: 'uk' });
    expect(state.calls).toEqual([
      {
        path: '/store/checkout',
        header: { 'idempotency-key': KEY, 'x-cart-token': CART_TOKEN },
        body: {
          paymentMethod: 'cod',
          // No paternal name sent when it was left empty.
          customer: {
            lastName: 'Коваль',
            firstName: 'Олена',
            email: 'olena@example.com',
            phone: '067 123 45 67',
          },
          locale: 'uk',
          delivery: { pickupPointId: POINT },
          expectedTotal: money(49_000),
        },
      },
    ]);
    expect(written()).toEqual({
      '__Host-cart-count': '0',
      '__Host-orders': `${ORDER}.${ORDER_TOKEN}`,
    });
  });

  it("keeps the browser's earlier guest orders beside the new one (TP7 of #430)", async () => {
    const earlier = `0193b6d0-0000-7000-8000-000000000002.${'e'.repeat(43)}`;
    state.cookies.set('__Host-orders', earlier);
    state.answers.set('/store/checkout', { status: 201, body: placed('cod') });

    await redirectOf(() => placeOrder(IDLE, form()));

    expect(written()['__Host-orders']).toBe(`${earlier},${ORDER}.${ORDER_TOKEN}`);
  });

  it('starts a card payment with a new key and the guest token, then goes to the bank', async () => {
    state.answers.set('/store/checkout', { status: 201, body: placed('card') });
    state.answers.set(`/store/orders/{id}/payments`, {
      status: 201,
      body: attempt({ kind: 'redirect', url: 'https://pay.mbnk.biz/abc' }),
    });

    const target = await redirectOf(() => placeOrder(IDLE, form({ payment: 'card:monobank' })));

    expect(target).toEqual({ external: 'https://pay.mbnk.biz/abc' });
    const payment = state.calls[1];
    expect(payment?.path).toBe('/store/orders/{id}/payments');
    expect(payment?.body).toEqual({ provider: 'monobank' });
    expect(payment?.header['x-order-token']).toBe(ORDER_TOKEN);
    expect(payment?.header['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
    expect(payment?.header['idempotency-key']).not.toBe(KEY);
  });

  it("hands LiqPay's posted form to the page", async () => {
    state.answers.set('/store/checkout', { status: 201, body: placed('card') });
    const fields = { data: 'eyJ2ZXJzaW9uIjozfQ', signature: 'c2lnbg' };
    state.answers.set(`/store/orders/{id}/payments`, {
      status: 201,
      body: attempt({ kind: 'form', action: 'https://www.liqpay.ua/api/3/checkout', fields }),
    });

    const result = await placeOrder(IDLE, form({ payment: 'card:liqpay' }));

    expect(result.providerForm).toEqual({ action: 'https://www.liqpay.ua/api/3/checkout', fields });
  });

  it('opens the order with a note when the bank cannot be reached', async () => {
    state.answers.set('/store/checkout', { status: 201, body: placed('card') });
    state.answers.set(`/store/orders/{id}/payments`, {
      status: 503,
      body: problem(503, 'provider_unavailable'),
    });

    const target = await redirectOf(() => placeOrder(IDLE, form({ payment: 'card:monobank' })));

    expect(target).toEqual({
      href: { pathname: `/orders/${ORDER}`, query: { payment: 'failed' } },
      locale: 'uk',
    });
  });

  it('places the order with the discount code applied on the page (#330)', async () => {
    state.answers.set('/store/checkout', { status: 201, body: placed('cod') });

    await redirectOf(() =>
      placeOrder(IDLE, form({ discountCode: 'SUMMER10', expectedAmount: '44100' })),
    );

    expect(state.calls[0]?.body).toMatchObject({
      discountCode: 'SUMMER10',
      expectedTotal: money(44_100),
    });
  });

  it('sends no discount code when none is applied', async () => {
    state.answers.set('/store/checkout', { status: 201, body: placed('cod') });

    await redirectOf(() => placeOrder(IDLE, form()));

    expect(state.calls[0]?.body).not.toHaveProperty('discountCode');
  });

  it('keeps no guest token for a signed-in customer', async () => {
    state.session = 's'.repeat(43);
    state.answers.set('/store/checkout', { status: 201, body: placed('cod', false) });

    await redirectOf(() => placeOrder(IDLE, form()));

    expect(written()).toEqual({ '__Host-cart-count': '0' });
  });

  it('shows the new total when the price changed, refreshes the page, and makes a new key', async () => {
    state.answers.set('/store/checkout', {
      status: 409,
      body: problem(409, 'price_changed', { total: money(52_000) }),
    });

    const result = await placeOrder(IDLE, form());

    expect(result).toMatchObject({ formError: 'price_changed', newTotal: money(52_000) });
    expect(result.key).not.toBe(KEY);
    expect(state.refreshed).toBe(1);
    expect(state.sets).toEqual([]);
  });

  it("marks the API's field errors by the form's names and refills the contacts", async () => {
    state.answers.set('/store/checkout', {
      status: 400,
      body: problem(400, 'validation_error', {
        errors: [
          { in: 'body', pointer: '/customer/lastName', code: 'cyrillic_required', detail: 'x' },
          { in: 'body', pointer: '/customer/phone', code: 'invalid_phone', detail: 'x' },
        ],
      }),
    });

    const result = await placeOrder(IDLE, form({ lastName: 'Koval' }));

    expect(result.fieldErrors).toEqual({ lastName: 'cyrillic_required', phone: 'invalid_phone' });
    expect(result.values).toMatchObject({ lastName: 'Koval', phone: '067 123 45 67' });
  });

  it('checks the form with the contract before any call', async () => {
    const result = await placeOrder(
      IDLE,
      form({ payment: '', pickupPointId: '', firstName: '', email: 'no' }),
    );

    expect(result.fieldErrors).toEqual({
      firstName: 'too_small',
      email: 'invalid_format',
      pickupPointId: 'invalid_format',
      payment: 'required',
    });
    expect(state.calls).toEqual([]);
  });

  it('refuses an unknown payment choice before any call', async () => {
    const result = await placeOrder(IDLE, form({ payment: 'card:paypal' }));

    expect(result.fieldErrors).toEqual({ payment: 'required' });
    expect(state.calls).toEqual([]);
  });

  it('passes a refusal on as its code, with a new key for the next try', async () => {
    state.answers.set('/store/checkout', { status: 409, body: problem(409, 'cod_unavailable') });

    const result = await placeOrder(IDLE, form());

    expect(result).toMatchObject({ formError: 'cod_unavailable' });
    expect(result.key).not.toBe(KEY);
  });

  it('keeps the key when the order was placed but its answer broke the contract', async () => {
    state.answers.set('/store/checkout', { status: 201, body: { orderId: 'nope' } });

    const result = await placeOrder(IDLE, form());

    // A retry with the same key returns that order instead of placing a second one.
    expect(result).toMatchObject({ formError: 'unknown_error', key: KEY });
  });

  it('keeps the changed total for the discount after another refusal (#430 P9)', async () => {
    const withCode = (amount: number, key: string) =>
      form({ discountCode: 'SUMMER10', expectedAmount: String(amount), idempotencyKey: key });
    state.answers.set('/store/checkout', {
      status: 409,
      body: problem(409, 'price_changed', { total: money(48_600) }),
    });
    const repriced = await placeOrder(IDLE, withCode(45_000, KEY));
    expect(repriced.discount).toEqual({ code: 'SUMMER10', total: money(48_600) });

    for (const answer of [
      { status: 409, body: problem(409, 'cod_limit') },
      { status: 400, body: problem(400, 'validation_error') },
      { status: 500, body: {} },
      { status: 201, body: { orderId: 'nope' } },
      'throw',
    ] satisfies Answer[]) {
      state.answers.set('/store/checkout', answer);
      const refused = await placeOrder(repriced, withCode(48_600, repriced.key));
      expect(refused.discount).toEqual({ code: 'SUMMER10', total: money(48_600) });
    }
    const unfilled = withCode(48_600, repriced.key);
    unfilled.set('lastName', '');
    expect((await placeOrder(repriced, unfilled)).discount?.total).toEqual(money(48_600));
  });

  it('does not bring a refused discount code back with a later refusal (#430 P9)', async () => {
    state.answers.set('/store/checkout', {
      status: 409,
      body: problem(409, 'discount_code_expired'),
    });
    const first = await placeOrder(IDLE, form({ discountCode: 'SUMMER10' }));
    expect(first.discount).toEqual({ code: 'SUMMER10', total: null });
    state.answers.set('/store/checkout', { status: 409, body: problem(409, 'cod_limit') });

    const second = await placeOrder(first, form({ idempotencyKey: first.key }));

    expect(second.discount).toEqual({ code: 'SUMMER10', total: null });
  });

  it('renders the page again when the cart turned out empty (#430 P15)', async () => {
    state.answers.set('/store/checkout', { status: 400, body: problem(400, 'cart_empty') });

    expect(await placeOrder(IDLE, form())).toMatchObject({ formError: 'cart_empty' });
    expect(state.refreshed).toBe(1);
  });

  it('says the service is unavailable when the API cannot be reached', async () => {
    state.answers.set('/store/checkout', 'throw');

    expect(await placeOrder(IDLE, form())).toMatchObject({ formError: 'unavailable' });
    expect(state.steps).toEqual([]);
  });

  it.each<[string, Answer]>([
    ['no answer', 'throw'],
    ['a server error', { status: 500, body: problem(500, 'internal_error') }],
    ["a proxy's error page", { status: 502, body: '<html></html>' }],
  ])(
    'reaches the order it placed when its first answer was lost: %s (#430 P2)',
    async (_, lost) => {
      state.answers.set('/store/checkout', lost);
      const first = await placeOrder(IDLE, form());
      expect(first.formError).toBeDefined();
      state.answers.set('/store/checkout', { status: 201, body: placed('cod') });

      const target = await redirectOf(() => placeOrder(first, form({ idempotencyKey: first.key })));

      // The same key, so the API answers with the order it placed, and the guest gets its token.
      expect(state.calls.map((call) => call.header['idempotency-key'])).toEqual([KEY, KEY]);
      expect(target).toEqual({ href: `/orders/${ORDER}`, locale: 'uk' });
      expect(written()['__Host-orders']).toBe(`${ORDER}.${ORDER_TOKEN}`);
      // Two tries, one order in the reports (#676).
      expect(state.steps).toEqual(['order']);
    },
  );

  describe('after lost answers and a changed form (#477 V9)', () => {
    const REUSED: Answer = { status: 422, body: problem(422, 'idempotency_key_reused') };
    const names = () =>
      state.calls.map(
        (call) => (call.body as { customer: { firstName: string } }).customer.firstName,
      );

    it('opens the order one of the earlier tries placed', async () => {
      state.next = ['throw', 'throw', REUSED, REUSED, { status: 200, body: placed('card') }];
      const first = await placeOrder(IDLE, form({ firstName: 'Олена' }));
      const second = await placeOrder(first, form({ firstName: 'Олеся' }));

      const target = await redirectOf(() => placeOrder(second, form({ firstName: 'Ольга' })));

      // The third is refused, then the first two are repeated as they were, all with one key.
      expect(names()).toEqual(['Олена', 'Олеся', 'Ольга', 'Олена', 'Олеся']);
      expect(new Set(state.calls.map((call) => call.header['idempotency-key'])).size).toBe(1);
      expect(target).toEqual({
        href: { pathname: `/orders/${ORDER}`, query: { placed: 'earlier' } },
        locale: 'uk',
      });
      expect(written()['__Host-orders']).toBe(`${ORDER}.${ORDER_TOKEN}`);
      expect(written()['__Host-cart-count']).toBe('0');
    });

    it.each<[string, Answer]>([
      ['no answer', 'throw'],
      ['a server error', { status: 503, body: problem(503, 'internal_error') }],
    ])('keeps looking when a repeat is lost too: %s', async (_, lost) => {
      state.next = ['throw', REUSED, lost];
      const first = await placeOrder(IDLE, form());
      const second = await placeOrder(first, form({ firstName: 'Ольга' }));
      expect(second).toMatchObject({ key: KEY, formError: 'unavailable' });

      state.next = [REUSED, { status: 200, body: placed('cod') }];
      expect(
        await redirectOf(() => placeOrder(second, form({ firstName: 'Ольга' }))),
      ).toMatchObject({
        href: { query: { placed: 'earlier' } },
      });
    });

    it('still finds it when a mistake in the form came between', async () => {
      state.next = ['throw', REUSED, { status: 200, body: placed('cod') }];
      const first = await placeOrder(IDLE, form());
      const mistake = await placeOrder(first, form({ lastName: '' }));
      expect(mistake.fieldErrors).toHaveProperty('lastName');

      const again = form({ idempotencyKey: mistake.key, firstName: 'Ольга' });
      expect(await redirectOf(() => placeOrder(mistake, again))).toMatchObject({
        href: { query: { placed: 'earlier' } },
      });
    });

    it('still finds it after too many tries in a minute (#484 W3)', async () => {
      const LIMITED: Answer = { status: 429, body: problem(429, 'rate_limited') };
      // The API counts tries before it looks at the key: a 429 says nothing about the order.
      state.next = ['throw', LIMITED, REUSED, LIMITED];
      const first = await placeOrder(IDLE, form());
      const limited = await placeOrder(first, form({ firstName: 'Ольга' }));
      expect(limited).toMatchObject({ key: KEY, formError: 'rate_limited' });
      // The repeats of the earlier tries count too.
      const again = await placeOrder(limited, form({ firstName: 'Ольга' }));
      expect(again).toMatchObject({ key: KEY, formError: 'rate_limited' });
      expect(again.unanswered).toHaveLength(1);

      state.next = [REUSED, { status: 200, body: placed('cod') }];
      expect(await redirectOf(() => placeOrder(again, form({ firstName: 'Ольга' })))).toMatchObject(
        {
          href: { query: { placed: 'earlier' } },
        },
      );
    });

    it('opens it when the answer was lost on the way to the browser (#771)', async () => {
      vi.stubGlobal('window', {});
      const lost = keepingCheckout(() => Promise.reject(new TypeError('Failed to fetch')));
      const first = await lost(IDLE, form({ customerNote: 'Подзвоніть\r\nввечері ' }));
      // Pressed again without a connection: remembered once.
      const second = await lost(first, form({ customerNote: 'Подзвоніть\nввечері' }));
      vi.unstubAllGlobals();
      expect(second).toMatchObject({
        key: KEY,
        formError: 'connection_lost',
        values: { firstName: 'Олена', phone: '067 123 45 67', customerNote: 'Подзвоніть\nввечері' },
      });
      expect(second.unanswered).toHaveLength(1);

      state.next = [REUSED, { status: 200, body: placed('cod') }];
      expect(
        await redirectOf(() => placeOrder(second, form({ firstName: 'Ольга' }))),
      ).toMatchObject({ href: { query: { placed: 'earlier' } } });
      expect(names()).toEqual(['Ольга', 'Олена']);
    });

    it('starts a new attempt when none of them placed it, or the browser sent nonsense', async () => {
      state.next = ['throw', REUSED, REUSED];
      const first = await placeOrder(IDLE, form());
      const second = await placeOrder(first, form({ firstName: 'Ольга' }));
      expect(second).toMatchObject({ formError: 'idempotency_key_reused' });
      expect(second.key).not.toBe(KEY);
      expect(second.unanswered).toBeUndefined();

      state.calls = [];
      state.next = [REUSED];
      const forged = { ...IDLE, unanswered: [{ paymentMethod: 'free' }] } as never;
      expect(await placeOrder(forged, form())).toMatchObject({
        formError: 'idempotency_key_reused',
      });
      expect(state.calls).toHaveLength(1);
    });
  });
});

describe('payOrder', () => {
  afterEach(() => {
    state.cookies.clear();
    state.calls = [];
    state.answers.clear();
    state.session = undefined;
  });

  const payForm = (provider = 'monobank') => {
    const data = new FormData();
    data.set('orderId', ORDER);
    data.set('provider', provider);
    data.set('locale', 'uk');
    return data;
  };

  it("pays a guest's order with the token this browser kept", async () => {
    state.cookies.set('__Host-orders', `${ORDER}.${ORDER_TOKEN}`);
    state.answers.set(`/store/orders/{id}/payments`, {
      status: 201,
      body: attempt({ kind: 'redirect', url: 'https://pay.mbnk.biz/xyz' }),
    });

    const target = await redirectOf(() => payOrder(IDLE, payForm()));

    expect(target).toEqual({ external: 'https://pay.mbnk.biz/xyz' });
    expect(state.calls[0]?.header['x-order-token']).toBe(ORDER_TOKEN);
  });

  it('pays an order placed as a guest after signing in, with its token (#430 P3)', async () => {
    state.session = 's'.repeat(43);
    state.cookies.set('__Host-orders', `${ORDER}.${ORDER_TOKEN}`);
    state.answers.set(`/store/orders/{id}/payments`, {
      status: 201,
      body: attempt({ kind: 'redirect', url: 'https://pay.mbnk.biz/xyz' }),
    });

    await redirectOf(() => payOrder(IDLE, payForm()));

    expect(state.calls[0]?.header['x-order-token']).toBe(ORDER_TOKEN);
  });

  it("sends no guest token for a customer's own order, which has none", async () => {
    state.session = 's'.repeat(43);
    state.cookies.set('__Host-orders', `${POINT}.${ORDER_TOKEN}`);
    state.answers.set(`/store/orders/{id}/payments`, {
      status: 201,
      body: attempt({ kind: 'redirect', url: 'https://pay.mbnk.biz/xyz' }),
    });

    await redirectOf(() => payOrder(IDLE, payForm()));

    expect(state.calls[0]?.header).not.toHaveProperty('x-order-token');
  });

  it('shows a refusal with a new key', async () => {
    state.answers.set(`/store/orders/{id}/payments`, {
      status: 409,
      body: problem(409, 'payment_window_closing'),
    });

    const result = await payOrder(IDLE, payForm());

    expect(result).toMatchObject({ formError: 'payment_window_closing' });
    expect(result.key).not.toBe(KEY);
  });

  it('refuses an unknown provider without calling the API', async () => {
    const result = await payOrder(IDLE, payForm('paypal'));

    expect(result.fieldErrors).toEqual({ provider: 'required' });
    expect(state.calls).toEqual([]);
  });
});
