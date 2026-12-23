import { afterEach, describe, expect, it, vi } from 'vitest';

import { suggest } from './suggestions';

interface MockState {
  calls: { path: string; query: unknown }[];
  answer: { status: number; body: unknown };
}

const EMPTY = { searches: [], categories: [], products: [] };
const state = vi.hoisted((): MockState => ({ calls: [], answer: { status: 200, body: {} } }));

vi.mock('../api-client', () => ({
  getApiClient: () =>
    Promise.resolve({
      GET: (path: string, init: { params: { query: unknown } }) => {
        state.calls.push({ path, query: init.params.query });
        const { status, body } = state.answer;
        const response = new Response(null, { status });
        return Promise.resolve(status < 400 ? { data: body, response } : { error: body, response });
      },
    }),
}));

const request = (query: string) => new Request(`http://127.0.0.1:3001/api/suggestions${query}`);

afterEach(() => {
  state.calls = [];
});

describe('GET /api/suggestions', () => {
  it('asks the API and lets only the visitor’s browser keep the answer', async () => {
    state.answer = { status: 200, body: EMPTY };
    const response = await suggest(request('?q=%20lon%20&locale=en'));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(EMPTY);
    expect(response.headers.get('cache-control')).toBe('private, max-age=300');
    expect(state.calls).toEqual([
      { path: '/store/suggestions', query: { q: 'lon', locale: 'en' } },
    ]);
  });

  it.each(['', '?q=l', '?q=lon&locale=de', '?q=lon&evil=1'])(
    'refuses "%s" without calling the API',
    async (query) => {
      const response = await suggest(request(query));
      expect(response.status).toBe(400);
      expect(state.calls).toEqual([]);
    },
  );

  it('passes "too many requests" on as a code, uncached', async () => {
    state.answer = {
      status: 429,
      body: {
        type: 'about:blank',
        title: 'Too many',
        status: 429,
        code: 'rate_limited',
        instance: '/x',
      },
    };
    const response = await suggest(request('?q=lon'));
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ code: 'rate_limited' });
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
});
