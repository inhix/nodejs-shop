import { PHASE_DEVELOPMENT_SERVER, PHASE_PRODUCTION_SERVER } from 'next/constants';
import { describe, expect, it } from 'vitest';

import config, { NOINDEX_HEADER, securityHeaders } from '../next.config';

function header(headers: readonly { key: string; value: string }[], key: string) {
  return headers.find((candidate) => candidate.key === key)?.value;
}

describe('next.config', () => {
  it('builds the standalone server the Docker image runs, without X-Powered-By', () => {
    const production = config(PHASE_PRODUCTION_SERVER);
    expect(production.output).toBe('standalone');
    expect(production.poweredByHeader).toBe(false);
  });

  it('sends X-Robots-Tag: noindex, nofollow and the security headers on every path', async () => {
    const rules = await config(PHASE_PRODUCTION_SERVER).headers?.();
    expect(rules).toEqual([
      { source: '/:path*', headers: [NOINDEX_HEADER, ...securityHeaders(false)] },
    ]);
    expect(NOINDEX_HEADER).toEqual({ key: 'X-Robots-Tag', value: 'noindex, nofollow' });
  });

  // #128, F4: a signed-in staff member must not be clickjacked from another site.
  it('lets no page frame the admin, and loads scripts from this origin only', () => {
    const headers = securityHeaders(false);
    expect(header(headers, 'Content-Security-Policy')).toBe(
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' blob: data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; " +
        "form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests",
    );
    expect(header(headers, 'Strict-Transport-Security')).toBe(
      'max-age=63072000; includeSubDomains',
    );
    expect(header(headers, 'X-Content-Type-Options')).toBe('nosniff');
    expect(header(headers, 'Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    expect(header(headers, 'X-Frame-Options')).toBe('DENY');
  });

  it('allows eval and plain http only for the development server', async () => {
    const rules = await config(PHASE_DEVELOPMENT_SERVER).headers?.();
    const policy = header(rules?.[0]?.headers ?? [], 'Content-Security-Policy');
    expect(policy).toContain("'unsafe-eval'");
    expect(policy).not.toContain('upgrade-insecure-requests');
  });

  // #319: the dev server trusts only `localhost` for its hot-reload WebSocket; the documented
  // dev URLs use 127.0.0.1, where pages would otherwise never hydrate. A hostname, no port.
  it('lets pages opened at 127.0.0.1 reach the development server', () => {
    expect(config(PHASE_DEVELOPMENT_SERVER).allowedDevOrigins).toEqual(['127.0.0.1']);
  });
});
