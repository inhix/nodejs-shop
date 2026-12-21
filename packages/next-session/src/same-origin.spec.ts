import { describe, expect, it } from 'vitest';

import { assertSameOrigin, CrossOriginRequestError } from './same-origin.js';

function request(method: string, headers: Record<string, string>): Request {
  return new Request('http://127.0.0.1:3001/session', { method, headers });
}

describe('assertSameOrigin', () => {
  it('accepts a state change from the same host', () => {
    expect(() => {
      assertSameOrigin(request('POST', { origin: 'https://shop.test', host: 'shop.test' }));
    }).not.toThrow();
  });

  it('compares with X-Forwarded-Host first, as Next.js does for server actions', () => {
    const headers = { origin: 'https://shop.test', host: '10.0.0.5:3000' };

    expect(() => {
      assertSameOrigin(request('DELETE', { ...headers, 'x-forwarded-host': 'shop.test, lb' }));
    }).not.toThrow();
    expect(() => {
      assertSameOrigin(request('DELETE', headers));
    }).toThrow(CrossOriginRequestError);
  });

  it.each([
    ['another site', { origin: 'https://evil.test', host: 'shop.test' }],
    ['another port', { origin: 'https://shop.test:8443', host: 'shop.test' }],
    ['an opaque origin', { origin: 'null', host: 'shop.test' }],
    ['no Origin', { host: 'shop.test' }],
  ])('refuses a POST from %s', (_, headers) => {
    expect(() => {
      assertSameOrigin(request('POST', headers));
    }).toThrow(CrossOriginRequestError);
  });

  it('lets safe methods through, which never change state', () => {
    expect(() => {
      assertSameOrigin(request('GET', { origin: 'https://evil.test', host: 'shop.test' }));
    }).not.toThrow();
  });

  it('answers with 403', () => {
    expect(new CrossOriginRequestError().status).toBe(403);
  });
});
