import { describe, expect, it } from 'vitest';

import { clientHeaders, clientIpHeaders } from './client-ip.js';

function forwardedFor(...values: string[]): Headers {
  const headers = new Headers();
  for (const value of values) headers.append('x-forwarded-for', value);
  return headers;
}

describe('clientIpHeaders', () => {
  it('passes the chain the load balancer built on to the API', () => {
    expect(clientIpHeaders(forwardedFor('198.51.100.7'))).toEqual({
      'x-forwarded-for': '198.51.100.7',
    });
    expect(clientIpHeaders(forwardedFor('203.0.113.1, 2001:db8::1'))).toEqual({
      'x-forwarded-for': '203.0.113.1, 2001:db8::1',
    });
  });

  it('keeps headers sent more than once, in order', () => {
    expect(clientIpHeaders(forwardedFor('203.0.113.1', '198.51.100.7'))).toEqual({
      'x-forwarded-for': '203.0.113.1, 198.51.100.7',
    });
  });

  it('drops what a client wrote left of the last entry that is not an IP address', () => {
    expect(clientIpHeaders(forwardedFor('203.0.113.1, unknown, 198.51.100.7'))).toEqual({
      'x-forwarded-for': '198.51.100.7',
    });
    expect(clientIpHeaders(forwardedFor('<script>, 198.51.100.7'))).toEqual({
      'x-forwarded-for': '198.51.100.7',
    });
  });

  it('keeps at most the last ten hops', () => {
    const many = Array.from({ length: 30 }, (_, index) => `10.0.0.${String(index)}`);
    expect(clientIpHeaders(forwardedFor(many.join(',')))).toEqual({
      'x-forwarded-for': many.slice(-10).join(', '),
    });
  });

  it('sends nothing without a usable address, so the API sees the Next.js server', () => {
    expect(clientIpHeaders(new Headers())).toEqual({});
    expect(clientIpHeaders(forwardedFor(''))).toEqual({});
    expect(clientIpHeaders(forwardedFor('203.0.113.1, not-an-ip'))).toEqual({});
  });
});

describe('clientHeaders', () => {
  const CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131.0.0.0 Safari/537.36';

  it("passes the browser's User-Agent on with its IP", () => {
    const incoming = new Headers({ 'x-forwarded-for': '198.51.100.7', 'user-agent': CHROME });
    expect(clientHeaders(incoming)).toEqual({
      'x-forwarded-for': '198.51.100.7',
      'user-agent': CHROME,
    });
  });

  it('sends no User-Agent of its own when the browser sent none', () => {
    expect(clientHeaders(new Headers({ 'x-forwarded-for': '198.51.100.7' }))).toEqual({
      'x-forwarded-for': '198.51.100.7',
    });
    expect(clientHeaders(new Headers())).toEqual({});
  });
});
