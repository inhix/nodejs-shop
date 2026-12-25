import { describe, expect, it, vi } from 'vitest';

import { requireAccount } from './require-account';

const state = vi.hoisted(() => ({ status: 200 }));
vi.mock('../api-client', () => ({
  getApiClient: () =>
    Promise.resolve({
      GET: () =>
        Promise.resolve({ error: {}, response: new Response(null, { status: state.status }) }),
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

describe('requireAccount', () => {
  it('sends a visitor without a live session to sign in, and back afterwards (TQ7 of #432)', async () => {
    state.status = 401;
    await expect(requireAccount('uk', '/account/orders')).rejects.toMatchObject({
      target: { href: { pathname: '/login', query: { next: '/account/orders' } }, locale: 'uk' },
    });
  });

  it('leaves an outage to the page: the customer is not signed out by it', async () => {
    state.status = 503;
    expect(await requireAccount('uk', '/account')).toMatchObject({
      ok: false,
      error: { status: 503 },
    });
  });
});
