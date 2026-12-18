import { PHASE_DEVELOPMENT_SERVER, PHASE_PRODUCTION_SERVER } from 'next/constants';
import { describe, expect, it } from 'vitest';

import config from '../next.config';
import { securityHeaders } from './security-headers';

describe('next.config', () => {
  it('builds the standalone server the Docker image runs, without X-Powered-By', () => {
    const production = config(PHASE_PRODUCTION_SERVER);
    expect(production.output).toBe('standalone');
    expect(production.poweredByHeader).toBe(false);
  });

  // #128, F4. Also on the paths the proxy skips: Next's files, health checks, favicon.ico.
  it('sends the security headers, with the default CSP, on every path', async () => {
    const rules = await config(PHASE_PRODUCTION_SERVER).headers?.();
    expect(rules).toEqual([
      { source: '/:path*', headers: securityHeaders({ development: false }) },
    ]);
  });

  it('uses the development policy only for the development server', async () => {
    const rules = await config(PHASE_DEVELOPMENT_SERVER).headers?.();
    expect(rules).toEqual([{ source: '/:path*', headers: securityHeaders({ development: true }) }]);
  });
});
