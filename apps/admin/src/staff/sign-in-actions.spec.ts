import type { CurrentUser, Role } from '@shop/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { signIn, signOut } from './sign-in-actions';

const state = vi.hoisted(() => ({
  sets: [] as { name: string; value: string }[],
  session: undefined as string | undefined,
}));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () =>
    Promise.resolve({
      get: (name: string) =>
        name === '__Host-session' && state.session !== undefined
          ? { name, value: state.session }
          : undefined,
      set: (name: string, value: string) => {
        state.sets.push({ name, value });
      },
    }),
}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Redirect(url);
  },
}));

class Redirect extends Error {
  constructor(readonly url: string) {
    super(`redirect to ${url}`);
  }
}

const TOKEN = 'b'.repeat(43);

type SecondFactorState = CurrentUser['secondFactor'];

interface Sent {
  path: string;
  authorization: string | null;
}

function stubApi(
  role: Role,
  secondFactor: SecondFactorState = 'verified',
  locale: CurrentUser['locale'] = 'uk',
): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal('fetch', (request: Request) => {
    const path = new URL(request.url).pathname;
    sent.push({ path, authorization: request.headers.get('authorization') });
    if (path === '/auth/logout') return Promise.resolve(new Response(null, { status: 204 }));
    const user = {
      id: '01937a5e-0000-7000-8000-000000000001',
      email: 'john.doe@example.com',
      firstName: 'John',
      lastName: 'Doe',
      role,
      locale,
      emailVerified: true,
      paternalName: null,
      phone: null,
    };
    if (path === '/me') {
      const session = { expiresAt: '2026-12-25T00:00:00.000Z', absoluteExpiresAt: null };
      return Promise.resolve(Response.json({ ...user, secondFactor, session }));
    }
    const expiresAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    return Promise.resolve(Response.json({ token: TOKEN, expiresAt, user }));
  });
  return sent;
}

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

const credentials = { email: 'john.doe@example.com', password: 'correct horse' };

/** The redirect an action ended with. */
async function redirectOf(action: Promise<unknown>): Promise<string> {
  const thrown: unknown = await action.catch((error: unknown) => error);
  if (!(thrown instanceof Redirect)) throw new Error('The action did not redirect');
  return thrown.url;
}

describe('sign-in actions', () => {
  beforeEach(() => {
    vi.stubEnv('API_URL', 'http://api.test');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    state.sets = [];
    state.session = undefined;
  });

  it('keeps a staff session and goes to next', async () => {
    stubApi('staff');

    const url = await redirectOf(signIn({ at: 0 }, form({ ...credentials, next: '/orders' })));

    expect(url).toBe('/orders');
    expect(state.sets).toContainEqual({ name: '__Host-session', value: TOKEN });
    expect(state.sets).toContainEqual({ name: '__Host-had-session', value: '1' });
  });

  it.each([
    ['uk', 'uk'],
    ['ru', 'ru'],
    // The admin is not in English.
    ['en', 'uk'],
  ] as const)("shows a %s account's admin in %s (#729)", async (account, admin) => {
    stubApi('staff', 'verified', account);

    await redirectOf(signIn({ at: 0 }, form(credentials)));

    expect(state.sets).toContainEqual({ name: '__Host-language', value: admin });
  });

  it('asks for the second factor first, keeping next', async () => {
    const sent = stubApi('staff', 'required');

    const url = await redirectOf(signIn({ at: 0 }, form({ ...credentials, next: '/orders?q=1' })));

    expect(url).toBe('/second-factor?next=%2Forders%3Fq%3D1');
    // About the session just made, not one the browser had before.
    expect(sent).toContainEqual({ path: '/me', authorization: `Bearer ${TOKEN}` });
  });

  it('has the second factor set up first when there is none, keeping next', async () => {
    stubApi('staff', 'setup_required');

    const url = await redirectOf(signIn({ at: 0 }, form({ ...credentials, next: '/orders?q=1' })));

    expect(url).toBe('/second-factor/set-up?next=%2Forders%3Fq%3D1');
  });

  it("ends a customer's new session at once and shows no access", async () => {
    const sent = stubApi('customer');

    const url = await redirectOf(signIn({ at: 0 }, form(credentials)));

    expect(url).toBe('/no-access');
    expect(sent).toContainEqual({ path: '/auth/logout', authorization: `Bearer ${TOKEN}` });
    // Only clearing writes: the token never reaches a cookie.
    expect(state.sets.filter((set) => set.value !== '')).toEqual([]);
  });

  it('refuses a missing password before calling the API', async () => {
    const sent = stubApi('staff');

    const result = await signIn({ at: 0 }, form({ email: credentials.email, password: '' }));

    expect(result.fieldErrors).toEqual({ password: 'passwordMissing' });
    expect(sent).toEqual([]);
  });

  it('ends the session at the API when staff sign out (TQ1 of #432)', async () => {
    state.session = TOKEN;
    const sent = stubApi('staff');

    expect(await redirectOf(signOut())).toBe('/login');
    expect(sent).toEqual([{ path: '/auth/logout', authorization: `Bearer ${TOKEN}` }]);
  });

  it('clears the cookies at sign-out even when the API is down', async () => {
    state.session = TOKEN;
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('fetch failed')));

    expect(await redirectOf(signOut())).toBe('/login');
    expect(state.sets.map((set) => set.name)).toEqual(
      expect.arrayContaining(['__Host-session', '__Host-session-check', '__Host-had-session']),
    );
    expect(state.sets.every((set) => set.value === '')).toBe(true);
  });
});
