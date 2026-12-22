import { afterEach, describe, expect, it, vi } from 'vitest';

import { getApiClient } from './api-client';

const incoming = vi.hoisted(() => ({
  headers: new Headers(),
  session: undefined as string | undefined,
}));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(incoming.headers),
  cookies: () =>
    Promise.resolve({
      get: (name: string) =>
        name === '__Host-session' && incoming.session !== undefined
          ? { name, value: incoming.session }
          : undefined,
    }),
}));

function stubFetch(): Request[] {
  const requests: Request[] = [];
  vi.stubGlobal('fetch', (request: Request) => {
    requests.push(request);
    return Promise.resolve(new Response('{}', { headers: { 'content-type': 'application/json' } }));
  });
  return requests;
}

describe('getApiClient', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    incoming.session = undefined;
  });

  it("forwards the browser's X-Forwarded-For to the API", async () => {
    vi.stubEnv('API_URL', 'http://api.test');
    incoming.headers = new Headers({ 'x-forwarded-for': 'forged, 198.51.100.7' });
    const requests = stubFetch();

    await (await getApiClient()).GET('/health/ready');

    expect(requests[0]?.url).toBe('http://api.test/health/ready');
    expect(requests[0]?.headers.get('x-forwarded-for')).toBe('198.51.100.7');
  });

  it('sends the session cookie as a bearer token', async () => {
    vi.stubEnv('API_URL', 'http://api.test');
    incoming.session = 'a'.repeat(43);
    const requests = stubFetch();

    await (await getApiClient()).GET('/me');

    expect(requests[0]?.headers.get('authorization')).toBe(`Bearer ${'a'.repeat(43)}`);
  });
});
