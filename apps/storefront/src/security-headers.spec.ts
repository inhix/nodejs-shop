import { describe, expect, it } from 'vitest';

import { contentSecurityPolicy, securityHeaders } from './security-headers';

function header(headers: readonly { key: string; value: string }[], key: string) {
  return headers.find((candidate) => candidate.key === key)?.value;
}

describe('contentSecurityPolicy', () => {
  // #128, F4: nothing may frame the storefront, and scripts come from this origin only.
  it('is the strict policy in production', () => {
    expect(contentSecurityPolicy({ development: false })).toBe(
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' blob: data:; font-src 'self'; object-src 'none'; base-uri 'self'; " +
        "form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests",
    );
  });

  it('allows eval and plain http only in development', () => {
    const development = contentSecurityPolicy({ development: true });
    expect(development).toContain("script-src 'self' 'unsafe-inline' 'unsafe-eval';");
    expect(development).not.toContain('upgrade-insecure-requests');
    expect(contentSecurityPolicy({ development: false })).not.toContain('unsafe-eval');
  });

  it('allows images from the origin of the assets URL, without its path', () => {
    const local = { development: true, assetsBaseUrl: 'http://127.0.0.1:8333/shop-media' };
    expect(contentSecurityPolicy(local)).toContain(
      "img-src 'self' blob: data: http://127.0.0.1:8333;",
    );
    const cloudFront = { development: false, assetsBaseUrl: 'https://media.example.com/shop/' };
    expect(contentSecurityPolicy(cloudFront)).toContain(
      "img-src 'self' blob: data: https://media.example.com;",
    );
  });

  it('drops a default port, as the browser does when it compares origins', () => {
    const options = { development: false, assetsBaseUrl: 'https://media.example.com:443/shop' };
    expect(contentSecurityPolicy(options)).toContain(
      "img-src 'self' blob: data: https://media.example.com;",
    );
  });
});

describe('securityHeaders', () => {
  it('sends the CSP and the static headers', () => {
    const headers = securityHeaders({ development: false });
    expect(header(headers, 'Content-Security-Policy')).toBe(
      contentSecurityPolicy({ development: false }),
    );
    expect(header(headers, 'Strict-Transport-Security')).toBe(
      'max-age=63072000; includeSubDomains',
    );
    expect(header(headers, 'X-Content-Type-Options')).toBe('nosniff');
    expect(header(headers, 'Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    expect(header(headers, 'X-Frame-Options')).toBe('DENY');
  });
});
