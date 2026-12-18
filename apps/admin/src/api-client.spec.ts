import { afterEach, describe, expect, it, vi } from 'vitest';

import { getApiClient } from './api-client';

const incoming = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock('next/headers', () => ({ headers: () => Promise.resolve(incoming.headers) }));

describe('getApiClient', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("forwards the browser's X-Forwarded-For to the API", async () => {
    vi.stubEnv('API_URL', 'http://api.test');
    incoming.headers = new Headers({ 'x-forwarded-for': 'forged, 198.51.100.7' });
    const requests: Request[] = [];
    vi.stubGlobal('fetch', (request: Request) => {
      requests.push(request);
      return Promise.resolve(
        new Response('{}', { headers: { 'content-type': 'application/json' } }),
      );
    });

    await (await getApiClient()).GET('/health/ready');

    expect(requests[0]?.url).toBe('http://api.test/health/ready');
    expect(requests[0]?.headers.get('x-forwarded-for')).toBe('198.51.100.7');
  });
});
