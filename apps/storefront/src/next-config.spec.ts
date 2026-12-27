import { readFileSync } from 'node:fs';

import { PHASE_DEVELOPMENT_SERVER, PHASE_PRODUCTION_SERVER } from 'next/constants';
import { describe, expect, it } from 'vitest';

import config, { securityHeaders } from '../next.config';
import { PUBLIC_REVALIDATE_SECONDS } from './public-api-client';

function header(headers: readonly { key: string; value: string }[], key: string) {
  return headers.find((candidate) => candidate.key === key)?.value;
}

describe('next.config', () => {
  it('builds the standalone server the Docker image runs, without X-Powered-By', () => {
    const production = config(PHASE_PRODUCTION_SERVER);
    expect(production.output).toBe('standalone');
    expect(production.poweredByHeader).toBe(false);
  });

  // #432, Q3: with a longer one, the first visitor after a quiet night sees yesterday's price.
  it('never shows a kept page older than its revalidation time', () => {
    expect(config(PHASE_PRODUCTION_SERVER).expireTime).toBe(PUBLIC_REVALIDATE_SECONDS);
    const page = readFileSync(
      new URL('./app/[locale]/product/[slug]/page.tsx', import.meta.url),
      'utf8',
    );
    expect(page).toContain(`export const revalidate = ${String(PUBLIC_REVALIDATE_SECONDS)};`);
  });

  // Its container has no writable disk (#589, step 8e): each kept page would log an error.
  it('keeps finished pages in memory, not on the disk', () => {
    expect(config(PHASE_PRODUCTION_SERVER).experimental?.isrFlushToDisk).toBe(false);
  });

  // #128, F4: nothing may frame the storefront, and scripts come from this origin only.
  it('sends the security headers on every path', async () => {
    const rules = await config(PHASE_PRODUCTION_SERVER).headers?.();
    expect(rules?.[0]).toEqual({ source: '/:path*', headers: securityHeaders(false) });
    // The only exception is stricter: a logo opened by itself may run nothing (#666).
    expect(rules?.slice(1).map(({ source }) => source)).toEqual(['/shop-files/:file']);
    expect(header(rules?.[1]?.headers ?? [], 'Content-Security-Policy')).toMatch(
      /^default-src 'none';.* sandbox$/,
    );
    const headers = securityHeaders(false);
    expect(header(headers, 'Content-Security-Policy')).toBe(
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' blob: data:; font-src 'self'; object-src 'none'; base-uri 'self'; " +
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
    expect(header(securityHeaders(false), 'Content-Security-Policy')).not.toContain('unsafe-eval');
  });

  // #319: the dev server trusts only `localhost` for its hot-reload WebSocket; the documented
  // dev URLs use 127.0.0.1, where pages would otherwise never hydrate. A hostname, no port.
  it('lets pages opened at 127.0.0.1 reach the development server', () => {
    expect(config(PHASE_DEVELOPMENT_SERVER).allowedDevOrigins).toEqual(['127.0.0.1']);
  });
});
