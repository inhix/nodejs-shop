import { existsSync } from 'node:fs';
import { join } from 'node:path';

import type { NextConfig } from 'next';
import { PHASE_DEVELOPMENT_SERVER } from 'next/constants';
import createNextIntlPlugin from 'next-intl/plugin';

import { securityHeaders } from './src/security-headers';

// The monorepo root: standalone output must trace files outside this app (workspace packages).
const repoRoot = join(import.meta.dirname, '../..');

const withNextIntl = createNextIntlPlugin();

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
    turbopack: { root: repoRoot },
    poweredByHeader: false,
    // Agent rules live in the repo's CLAUDE.md; stop `next dev` from writing AGENTS.md.
    agentRules: false,
    // Every response, including those the proxy skips (Next's files, health checks). The CSP
    // depends on runtime config (the assets origin), so the proxy replaces it on pages; this
    // one is the safe default for the rest (src/security-headers.ts).
    headers: () =>
      Promise.resolve([
        {
          source: '/:path*',
          headers: securityHeaders({ development: phase === PHASE_DEVELOPMENT_SERVER }),
        },
      ]),
  });
}
