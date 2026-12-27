import { createErrorReporter } from '@shop/error-reports';
import type { ErrorReporter } from '@shop/error-reports';

import { ConfigValidationError, getConfig } from './config';
import { shopPictures } from './shop-files/shop-files';

/**
 * Next.js only logs errors thrown during startup and keeps serving 500s. Invalid config must
 * stop the process instead, so the container fails fast (CLAUDE.md: refuse to boot).
 */
export function validateConfigOrExit(): void {
  try {
    getConfig();
    shopPictures();
  } catch (error) {
    if (error instanceof ConfigValidationError) {
      process.stderr.write(`${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
}

let reporter: ErrorReporter | undefined;

/**
 * Next.js also passes the request, with its address and headers: neither may be reported. The
 * digest is in the server's log beside the error's own message.
 */
export function reportRequestError(
  error: unknown,
  context: { readonly routePath: string; readonly routeType: string },
): void {
  reporter ??= createErrorReporter({ ...getConfig(), app: 'storefront' });
  reporter.report({
    error,
    text: 'A request failed',
    tags: {
      // Next.js names a page with or without its file: one error, not two.
      route: context.routePath.replace(/\/(page|route)$/, ''),
      kind: context.routeType,
      digest: error instanceof Error && 'digest' in error ? error.digest : undefined,
    },
  });
}
