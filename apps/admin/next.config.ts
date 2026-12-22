import { existsSync } from 'node:fs';
import { join } from 'node:path';

import type { NextConfig } from 'next';
import { PHASE_DEVELOPMENT_SERVER } from 'next/constants';
import createNextIntlPlugin from 'next-intl/plugin';

// The monorepo root: standalone output must trace files outside this app (workspace packages).
const repoRoot = join(import.meta.dirname, '../..');

const withNextIntl = createNextIntlPlugin();

/** Staff-only app: search engines must not index any response, including non-HTML files. */
export const NOINDEX_HEADER = { key: 'X-Robots-Tag', value: 'noindex, nofollow' };

/**
 * Browser security headers on every response (#128, F4; Q1). A static policy, as in the Next.js
 * guide ("Without Nonces"): no page may frame this app (clickjacking), scripts and styles come
 * from this origin, and nothing loads plugins or posts forms elsewhere. Next's own inline
 * scripts need 'unsafe-inline' without nonces; revisit with nonces when a third-party script
 * (the payment widget) arrives. Development adds 'unsafe-eval' for fast refresh and drops the
 * upgrade to https, which would break http://127.0.0.1.
 */
export function securityHeaders(development: boolean) {
  const policy = [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${development ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(development ? [] : ['upgrade-insecure-requests']),
  ].join('; ');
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

  // next-intl's plugin points Next at src/i18n/request.ts.
  return withNextIntl({
    // Self-contained server in .next/standalone, used by the Docker image.
    output: 'standalone',
    outputFileTracingRoot: repoRoot,
    turbopack: { root: repoRoot },
    poweredByHeader: false,
    // Next's dev server trusts only `localhost` for its dev-only resources (the hot-reload
    // WebSocket); the documented dev URLs use 127.0.0.1, where pages would never hydrate (#319).
    // Development only: production builds have no such check.
    allowedDevOrigins: ['127.0.0.1'],
    // Agent rules live in the repo's CLAUDE.md; stop `next dev` from writing AGENTS.md.
    agentRules: false,
    headers: () =>
      Promise.resolve([
        {
          source: '/:path*',
          headers: [NOINDEX_HEADER, ...securityHeaders(phase === PHASE_DEVELOPMENT_SERVER)],
        },
      ]),
  });
}
