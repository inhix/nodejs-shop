import { existsSync } from 'node:fs';
import { join } from 'node:path';

import type { NextConfig } from 'next';
import { PHASE_DEVELOPMENT_SERVER } from 'next/constants';
import createNextIntlPlugin from 'next-intl/plugin';

import { contentSecurityPolicy } from './src/security/content-security-policy';

// The monorepo root: standalone output must trace files outside this app (workspace packages).
const repoRoot = join(import.meta.dirname, '../..');

const withNextIntl = createNextIntlPlugin();

/**
 * Browser security headers on every response (#128, F4; Q1). The Content-Security-Policy here
 * is the strict baseline, with images from this origin only. Pages get the same policy from the
 * proxy, plus the media origin, which is only known at run time (ADR 0027); a header the proxy
 * sets replaces this one.
 */
export function securityHeaders(development: boolean) {
  const policy = contentSecurityPolicy({ development });
  return [
    { key: 'Content-Security-Policy', value: policy },
    // Two years, the usual value; browsers ignore it over plain http.
    { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    // For browsers without frame-ancestors.
    { key: 'X-Frame-Options', value: 'DENY' },
  ];
}

export default function config(phase: string): NextConfig {
  // Local development shares the repo root .env with the API and Docker Compose. Next only
  // reads .env files next to the app, so load it here. Variables already set win.
  // Builds and the Docker image never read a .env file.
  const rootEnv = join(repoRoot, '.env');
  if (phase === PHASE_DEVELOPMENT_SERVER && existsSync(rootEnv)) {
    process.loadEnvFile(rootEnv);
  }

  // next-intl's plugin points Next at src/i18n/request.ts (ADR 0025).
  return withNextIntl({
    // Self-contained server in .next/standalone, used by the Docker image.
    output: 'standalone',
    outputFileTracingRoot: repoRoot,
    // The legal pages' texts are read at request time (#340): ship them with the server.
    outputFileTracingIncludes: { '/**': ['./content/legal/**/*.md'] },
    turbopack: { root: repoRoot },
    poweredByHeader: false,
    // The same as the product page's `revalidate` (PUBLIC_REVALIDATE_SECONDS): a page nobody
    // visited for longer is made again before it is shown, instead of showing yesterday's price
    // once more and refreshing afterwards (#432, Q3; ADR 0008 Amendments).
    expireTime: 300,
    // Finished pages are kept in memory only (50 MB, the default), so the server needs no writable
    // disk (#589, step 8e). A container's disk is gone after a release anyway.
    experimental: { isrFlushToDisk: false },
    // Next's dev server trusts only `localhost` for its dev-only resources (the hot-reload
    // WebSocket); the documented dev URLs use 127.0.0.1, where pages would never hydrate (#319).
    // Development only: production builds have no such check.
    allowedDevOrigins: ['127.0.0.1'],
    // Agent rules live in the repo's CLAUDE.md; stop `next dev` from writing AGENTS.md.
    agentRules: false,
    headers: () =>
      Promise.resolve([
        { source: '/:path*', headers: securityHeaders(phase === PHASE_DEVELOPMENT_SERVER) },
        // The shop's own pictures (#666). An SVG opened by itself is a page of this origin: it may
        // draw, and nothing else. Here, because these headers replace a route's own; the last wins.
        {
          source: '/shop-files/:file',
          headers: [
            {
              key: 'Content-Security-Policy',
              value: "default-src 'none'; style-src 'unsafe-inline'; sandbox",
            },
          ],
        },
      ]),
  });
}
