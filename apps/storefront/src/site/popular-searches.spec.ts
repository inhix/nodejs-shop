import { afterEach, describe, expect, it, vi } from 'vitest';

import { listPopularSearches } from './popular-searches';

const state = vi.hoisted(() => ({
  calls: [] as { path: string; query: unknown }[],
  status: 200,
}));

vi.mock('../public-api-client', () => ({
  getPublicApiClient: () => ({
    GET: (path: string, init: { params: { query: unknown } }) => {
      state.calls.push({ path, query: init.params.query });
      const response = new Response(null, { status: state.status });
      return Promise.resolve(
        state.status < 400 ? { data: { items: ['льон'] }, response } : { error: {}, response },
      );
    },
  }),
}));

const request = (query: string) =>
  new Request(`http://127.0.0.1:3001/api/popular-searches${query}`);

afterEach(() => {
  state.calls = [];
  state.status = 200;
});

describe('GET /api/popular-searches', () => {
  it('answers the popular searches in the asked language, kept for 5 minutes', async () => {
    const response = await listPopularSearches(request('?locale=en'));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ items: ['льон'] });
    expect(response.headers.get('cache-control')).toBe('private, max-age=300');
    expect(state.calls).toEqual([{ path: '/store/popular-searches', query: { locale: 'en' } }]);
  });

  it('refuses an unknown language without calling the API', async () => {
    expect((await listPopularSearches(request('?locale=de'))).status).toBe(400);
    expect(state.calls).toEqual([]);
  });

  it('passes a failure on, uncached', async () => {
    state.status = 503;
    const response = await listPopularSearches(request(''));
    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
});
