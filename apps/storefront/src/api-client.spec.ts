import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getApiClient } from './api-client';

const incoming = vi.hoisted(() => ({
  headers: new Headers(),
  session: undefined as string | undefined,
  cleared: 0,
}));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(incoming.headers),
  cookies: () =>
    Promise.resolve({
      get: (name: string) =>
        name === '__Host-session' && incoming.session !== undefined
          ? { name, value: incoming.session }
          : undefined,
      set: (name: string) => {
        if (name === '__Host-session') incoming.cleared += 1;
      },
    }),
}));

const TOKEN = 'a'.repeat(43);

function stubApi(...answers: Response[]): Request[] {
  const requests: Request[] = [];
  vi.stubGlobal('fetch', (request: Request) => {
    requests.push(request);
    return Promise.resolve(
      answers.shift() ?? new Response('{}', { headers: { 'content-type': 'application/json' } }),
    );
  });
  return requests;
}

describe('getApiClient', () => {
  beforeEach(() => {
    vi.stubEnv('API_URL', 'http://api.test');
    vi.stubEnv('STOREFRONT_URL', 'https://shop.example.com');
    vi.stubEnv('ASSETS_BASE_URL', 'https://media.example.com/shop-media');
    incoming.headers = new Headers({ 'x-forwarded-for': 'forged, 198.51.100.7' });
    incoming.session = undefined;
    incoming.cleared = 0;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("forwards the browser's X-Forwarded-For to the API, without a session for a guest", async () => {
    const requests = stubApi();

    await (await getApiClient()).GET('/health/ready');

    expect(requests[0]?.url).toBe('http://api.test/health/ready');
    expect(requests[0]?.headers.get('x-forwarded-for')).toBe('198.51.100.7');
    expect(requests[0]?.headers.has('authorization')).toBe(false);
  });

  it('sends the session cookie as a bearer token, keeping X-Forwarded-For', async () => {
    incoming.session = TOKEN;
    const requests = stubApi();

    await (await getApiClient()).GET('/me');

    expect(requests[0]?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(requests[0]?.headers.get('x-forwarded-for')).toBe('198.51.100.7');
  });

  it('on session_expired clears the cookie and answers the guest request', async () => {
    incoming.session = TOKEN;
    const expired = new Response(
      JSON.stringify({
        type: 'about:blank',
        title: 'Unauthorized',
        status: 401,
        code: 'session_expired',
        instance: '/store/cart',
      }),
      { status: 401, headers: { 'content-type': 'application/problem+json' } },
    );
    const requests = stubApi(expired);

    const { response } = await (await getApiClient()).GET('/health/ready');

    expect(response.status).toBe(200);
    expect(incoming.cleared).toBe(1);
    expect(requests.map((r) => r.headers.has('authorization'))).toEqual([true, false]);
    expect(requests[1]?.headers.get('x-forwarded-for')).toBe('198.51.100.7');
  });
});
