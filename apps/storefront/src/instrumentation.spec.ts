import type { ErrorReport } from '@shop/error-reports';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { onRequestError, register } from './instrumentation';

const reports = vi.hoisted((): ErrorReport[] => []);
vi.mock('@shop/error-reports', async (original) => ({
  ...(await original<object>()),
  createErrorReporter: () => ({ report: (report: ErrorReport) => void reports.push(report) }),
}));

// Next calls register() once when the server starts; it is what refuses to boot on bad config.
// Removing the call went unnoticed while only validateConfigOrExit() was tested (#120).
describe('register', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('stops the Node server when API_URL is missing', async () => {
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    vi.stubEnv('API_URL', undefined);
    // A real exit never returns; the mock throws so execution stops at the same point.
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('process.exit');
    });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

    await expect(register()).rejects.toThrow('process.exit');
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('does nothing in the edge runtime, which cannot read the Node config', async () => {
    vi.stubEnv('NEXT_RUNTIME', 'edge');
    vi.stubEnv('API_URL', undefined);
    const exit = vi.spyOn(process, 'exit');

    await register();
    expect(exit).not.toHaveBeenCalled();
  });
});

describe('onRequestError', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('reports the kind of page, never the address or headers', async () => {
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    vi.stubEnv('API_URL', 'http://127.0.0.1:3000');
    vi.stubEnv('STOREFRONT_URL', 'http://127.0.0.1:3001');
    vi.stubEnv('ASSETS_BASE_URL', 'http://127.0.0.1:8333/media');
    const error = Object.assign(new Error('x'), { digest: '123' });
    await onRequestError(
      error,
      { path: '/reset?email=olena@example.com', method: 'GET', headers: { cookie: 'session' } },
      {
        routerKind: 'App Router',
        routePath: '/products/[slug]/page',
        routeType: 'render',
        renderSource: 'react-server-components',
        revalidateReason: undefined,
      },
    );
    expect(reports).toEqual([
      {
        error,
        text: 'A request failed',
        tags: { route: '/products/[slug]', kind: 'render', digest: '123' },
      },
    ]);
  });
});
