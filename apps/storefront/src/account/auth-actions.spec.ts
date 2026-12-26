import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { register, signIn, signOut } from './auth-actions';

interface Call {
  method: string;
  path: string;
  init: Record<string, unknown> | undefined;
  sessionToken: string | undefined;
}
type Answer = { status: number; body?: unknown; headers?: Record<string, string> } | 'throw';

const state = vi.hoisted(() => ({
  cookies: new Map<string, string>(),
  sets: [] as { name: string; value: string; options: Record<string, unknown> }[],
  calls: [] as Call[],
  answers: new Map<string, Answer>(),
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

vi.mock('../api-client', () => ({
  getApiClient: (options: { sessionToken?: string } = {}) => {
    const call = (method: string) => (path: string, init?: Record<string, unknown>) => {
      state.calls.push({ method, path, init, sessionToken: options.sessionToken });
      const answer = state.answers.get(`${method} ${path}`) ?? { status: 500, body: {} };
      if (answer === 'throw') return Promise.reject(new TypeError('fetch failed'));
      const response = new Response(null, { status: answer.status, headers: answer.headers });
      return Promise.resolve(
        answer.status < 400 ? { data: answer.body, response } : { error: answer.body, response },
      );
    };
    return Promise.resolve({ GET: call('GET'), POST: call('POST') });
  },
}));

const SESSION = 's'.repeat(43);
const GUEST = 'g'.repeat(43);
const user = {
  id: '0193b6d0-0000-7000-8000-000000000001',
  email: 'olena@example.com',
  firstName: 'Олена',
  lastName: 'Коваль',
  role: 'customer',
  locale: 'uk',
  emailVerified: false,
  paternalName: null,
  phone: null,
};
const session = {
  token: SESSION,
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  user,
};
const cart = (quantities: number[]) => ({
  lines: quantities.map((quantity, index) => ({
    kind: 'product',
    variantId: `0193b6d0-0000-7000-8000-00000000001${String(index)}`,
    productId: '0193b6d0-0000-7000-8000-000000000009',
    productSlug: 'kedy',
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
});
const problem = (status: number, code: string, extra: object = {}) => ({
  type: 'about:blank',
  title: 'Refused',
  status,
  code,
  instance: '/auth',
  ...extra,
});

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  data.set('locale', 'uk');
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
const IDLE = { at: 0 };
const credentials = { email: 'olena@example.com', password: 'correct horse battery' };

describe('auth actions', () => {
  beforeEach(() => {
    state.answers.set('POST /auth/login', { status: 200, body: session });
    state.answers.set('POST /auth/register', { status: 201, body: session });
    state.answers.set('POST /me/cart/merge', { status: 200, body: cart([2, 1]) });
    state.answers.set('GET /store/cart', { status: 200, body: cart([4]) });
    state.answers.set('POST /auth/logout', { status: 204 });
  });

  afterEach(() => {
    state.cookies.clear();
    state.sets = [];
    state.calls = [];
    state.answers.clear();
  });

  describe('signIn', () => {
    it('keeps the session, merges the guest cart with the new session, and goes to next', async () => {
      state.cookies.set('__Host-cart', GUEST);

      const target = await redirectOf(() => signIn(IDLE, form({ ...credentials, next: '/cart' })));

      expect(target).toEqual({ href: '/cart', locale: 'uk' });
      expect(state.calls).toEqual([
        {
          method: 'POST',
          path: '/auth/login',
          init: { body: credentials },
          sessionToken: undefined,
        },
        {
          method: 'POST',
          path: '/me/cart/merge',
          init: { params: { header: { 'x-cart-token': GUEST } } },
          sessionToken: SESSION,
        },
      ]);
      expect(written()['__Host-session-check']).toMatch(/^\d+\.\d+$/);
      expect({ ...written(), '__Host-session-check': 'checked above' }).toEqual({
        '__Host-session': SESSION,
        '__Host-session-check': 'checked above',
        '__Host-signed-in': '1',
        // The API deleted the guest cart: forget its token.
        '__Host-cart': '',
        '__Host-cart-count': '3',
      });
    });

    it('without a guest cart, reads the account cart for the count, then goes to the account', async () => {
      const target = await redirectOf(() => signIn(IDLE, form(credentials)));

      expect(target).toEqual({ href: '/account', locale: 'uk' });
      expect(state.calls[1]).toMatchObject({
        method: 'GET',
        path: '/store/cart',
        sessionToken: SESSION,
      });
      expect(written()['__Host-cart-count']).toBe('4');
      expect(written()).not.toHaveProperty('__Host-cart');
    });

    it('still signs in when the merge fails, keeping the guest token for the next sign-in', async () => {
      state.cookies.set('__Host-cart', GUEST);
      state.answers.set('POST /me/cart/merge', 'throw');

      const target = await redirectOf(() => signIn(IDLE, form(credentials)));

      expect(target).toEqual({ href: '/account', locale: 'uk' });
      expect(written()['__Host-signed-in']).toBe('1');
      expect(written()).not.toHaveProperty('__Host-cart');
      expect(written()).not.toHaveProperty('__Host-cart-count');
    });

    it.each(['//evil.example/x', '/en//evil.example/x', '/en/en//evil.example/x'])(
      'ignores a next that leaves the site: %s',
      async (next) => {
        const target = await redirectOf(() => signIn(IDLE, form({ ...credentials, next })));

        expect(target).toEqual({ href: '/account', locale: 'uk' });
      },
    );

    it('answers wrong credentials with one form error, refills the email only, writes nothing', async () => {
      state.answers.set('POST /auth/login', {
        status: 401,
        body: problem(401, 'invalid_credentials'),
      });

      const result = await signIn(IDLE, form(credentials));

      expect(result).toMatchObject({
        formError: 'invalid_credentials',
        values: { email: 'olena@example.com' },
      });
      expect(JSON.stringify(result)).not.toContain('correct horse');
      expect(state.sets).toEqual([]);
    });

    it('says how many minutes to wait when rate-limited', async () => {
      state.answers.set('POST /auth/login', {
        status: 429,
        body: problem(429, 'rate_limited'),
        headers: { 'retry-after': '125' },
      });

      expect(await signIn(IDLE, form(credentials))).toMatchObject({
        formError: 'rate_limited',
        retryAfterMinutes: 3,
      });
    });

    it('says the service is unavailable when the API cannot be reached', async () => {
      state.answers.set('POST /auth/login', 'throw');

      expect(await signIn(IDLE, form(credentials))).toMatchObject({ formError: 'unavailable' });
    });

    it('checks the input with the contract before calling the API', async () => {
      const result = await signIn(IDLE, form({ email: 'not an email', password: '' }));

      expect(result.fieldErrors).toEqual({ email: 'invalid_format', password: 'too_small' });
      expect(state.calls).toEqual([]);
    });
  });

  it('takes the language from the form, and Ukrainian for anything else', async () => {
    expect(await redirectOf(() => signIn(IDLE, form({ ...credentials, locale: 'en' })))).toEqual({
      href: '/account',
      locale: 'en',
    });
    expect(
      await redirectOf(() => signIn(IDLE, form({ ...credentials, locale: '../evil' }))),
    ).toEqual({ href: '/account', locale: 'uk' });
  });

  describe('register', () => {
    const fields = { ...credentials, firstName: 'Олена', lastName: 'Коваль' };

    it('creates the account in the page language, signs in and merges the cart', async () => {
      state.cookies.set('__Host-cart', GUEST);

      const target = await redirectOf(() =>
        register(IDLE, form({ ...fields, next: '/cart', locale: 'en' })),
      );

      expect(target).toEqual({ href: '/cart', locale: 'en' });
      expect(state.calls[0]).toMatchObject({
        path: '/auth/register',
        init: { body: { ...fields, locale: 'en' } },
      });
      expect(state.calls[1]).toMatchObject({ path: '/me/cart/merge', sessionToken: SESSION });
      expect(written()['__Host-signed-in']).toBe('1');
    });

    it('marks the email when it is already registered', async () => {
      state.answers.set('POST /auth/register', { status: 409, body: problem(409, 'email_taken') });

      const result = await register(IDLE, form(fields));

      expect(result.fieldErrors).toEqual({ email: 'email_taken' });
      expect(result.values).toEqual({
        email: 'olena@example.com',
        firstName: 'Олена',
        lastName: 'Коваль',
      });
      expect(state.sets).toEqual([]);
    });

    it('marks the password the API found in breach lists', async () => {
      state.answers.set('POST /auth/register', {
        status: 400,
        body: problem(400, 'validation_error', {
          errors: [
            { in: 'body', pointer: '/password', code: 'password_breached', detail: 'Breached.' },
          ],
        }),
      });

      expect((await register(IDLE, form(fields))).fieldErrors).toEqual({
        password: 'password_breached',
      });
    });

    it('checks the rules before calling the API', async () => {
      const result = await register(IDLE, form({ ...fields, password: 'short', firstName: '' }));

      expect(result.fieldErrors).toEqual({ password: 'too_small', firstName: 'too_small' });
      expect(state.calls).toEqual([]);
    });
  });

  describe('signOut', () => {
    it('ends the API session, clears the session cookies, the hint and the count, goes home', async () => {
      const target = await redirectOf(() => signOut(form({ locale: 'en' })));

      expect(target).toEqual({ href: '/', locale: 'en' });
      expect(state.calls.map((call) => call.path)).toEqual(['/auth/logout']);
      expect(written()).toEqual({
        '__Host-session': '',
        '__Host-session-check': '',
        '__Host-signed-in': '',
        '__Host-cart-count': '',
        '__Host-orders': '',
      });
      expect(state.sets.every((set) => set.options.maxAge === 0)).toBe(true);
    });

    it('signs this device out even when the API cannot be reached', async () => {
      state.answers.set('POST /auth/logout', 'throw');

      await redirectOf(() => signOut(form({})));

      expect(written()['__Host-session']).toBe('');
      expect(written()['__Host-signed-in']).toBe('');
    });
  });
});
