import type { ApiClient } from '@shop/api-client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import * as delivery from './delivery-search.js';

vi.mock('server-only', () => ({}));

type Answer = { status: number; body?: unknown } | 'throw';

interface MockState {
  calls: { path: string; query: unknown }[];
  answer: Answer;
}

const state: MockState = { calls: [], answer: { status: 200 } };

const client = {
  GET: (path: string, init: { params: { query: unknown } }) => {
    state.calls.push({ path, query: init.params.query });
    const answer = state.answer;
    if (answer === 'throw') return Promise.reject(new TypeError('fetch failed'));
    const response = new Response(null, { status: answer.status });
    return Promise.resolve(
      answer.status < 400 ? { data: answer.body, response } : { error: answer.body, response },
    );
  },
} as unknown as ApiClient;
const getApiClient = () => Promise.resolve(client);
const searchCities = (asked: Request) => delivery.searchCities(asked, getApiClient);
const listPoints = (asked: Request) => delivery.listPoints(asked, getApiClient);

const CITY = '01a29061-dd48-7839-9714-50a724984ecb';
const cities = { items: [{ id: CITY, name: 'Київ', region: 'Київська' }] };
const points = {
  items: [
    {
      id: '01a29063-6c00-7e69-90fc-ef1b757c35f9',
      kind: 'branch',
      number: '1',
      name: 'Відділення №1',
      shortAddress: 'Київ, Пирогівський шлях, 135',
      postalCode: '03026',
      maxWeightKg: 1100,
      schedule: { Monday: '08:00-21:00' },
      latitude: 50.35,
      longitude: 30.54,
    },
  ],
  nextCursor: null,
};
const request = (path: string) => new Request(`http://127.0.0.1:3001${path}`);

afterEach(() => {
  state.calls = [];
  state.answer = { status: 200 };
});

describe('GET /api/delivery/cities', () => {
  it('asks the API with the checked query and lets the browser keep the answer for 5 minutes', async () => {
    state.answer = { status: 200, body: cities };

    const response = await searchCities(request('/api/delivery/cities?q=%D0%9A%D0%B8&limit=10'));

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, max-age=300');
    expect(await response.json()).toEqual(cities);
    expect(state.calls).toEqual([
      { path: '/store/delivery/cities', query: { q: 'Ки', limit: 10 } },
    ]);
  });

  it.each([
    ['one letter', '/api/delivery/cities?q=%D0%9A'],
    ['no query', '/api/delivery/cities'],
    ['an unknown key', '/api/delivery/cities?q=Kyiv&evil=1'],
    ['a limit above 20', '/api/delivery/cities?q=Kyiv&limit=50'],
  ])('refuses %s without calling the API, uncached', async (_case, path) => {
    const response = await searchCities(request(path));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ code: 'validation_error' });
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(state.calls).toEqual([]);
  });

  it('passes the API refusal on as a code only, uncached', async () => {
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

    const response = await searchCities(request('/api/delivery/cities?q=Kyiv'));

    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ code: 'rate_limited' });
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('answers 503 when the API cannot be reached', async () => {
    state.answer = 'throw';

    const response = await searchCities(request('/api/delivery/cities?q=Kyiv'));

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ code: 'unavailable' });
  });

  it('refuses an API answer of another shape rather than passing it on', async () => {
    state.answer = { status: 200, body: { items: [{ id: 'not-a-uuid' }] } };

    const response = await searchCities(request('/api/delivery/cities?q=Kyiv'));

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ code: 'unknown_error' });
  });
});

describe('GET /api/delivery/points', () => {
  it('asks for a city page with the filter, kind and cursor', async () => {
    state.answer = { status: 200, body: points };

    const response = await listPoints(
      request(`/api/delivery/points?cityId=${CITY}&limit=20&q=135&kind=branch&cursor=abc_-1`),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(points);
    expect(state.calls).toEqual([
      {
        path: '/store/delivery/points',
        query: { cityId: CITY, limit: 20, q: '135', kind: 'branch', cursor: 'abc_-1' },
      },
    ]);
  });

  it('passes cash-on-delivery as the string the API expects', async () => {
    state.answer = { status: 200, body: points };

    await listPoints(request(`/api/delivery/points?cityId=${CITY}&cod=true`));

    expect(state.calls[0]?.query).toMatchObject({ cod: 'true' });
  });

  it.each([
    ['no city', '/api/delivery/points'],
    ['a city that is not a UUID', '/api/delivery/points?cityId=kyiv'],
    ['an unknown kind', `/api/delivery/points?cityId=${CITY}&kind=courier`],
  ])('refuses %s without calling the API', async (_case, path) => {
    const response = await listPoints(request(path));

    expect(response.status).toBe(400);
    expect(state.calls).toEqual([]);
  });
});
