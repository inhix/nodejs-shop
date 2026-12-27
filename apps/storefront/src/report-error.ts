import 'server-only';
import { createErrorReporter } from '@shop/error-reports';
import type { ErrorReport, ErrorReporter } from '@shop/error-reports';

import { getConfig } from './config';

let reporter: ErrorReporter | undefined;

/** Reports an error Next.js does not tell `onRequestError` about, or one we handle (ADR 0046). */
export function reportError(report: ErrorReport): void {
  reporter ??= createErrorReporter({ ...getConfig(), app: 'storefront' });
  reporter.report(report);
}

/**
 * Reports when the API gave no answer at all: refused, broken off or too late. The forms turn that
 * into a message to the visitor, so nobody else would hear of it (#686 C1). An answer that says no
 * is none of these, and the API reports its own errors.
 */
export async function reportingNoAnswer<T>(ask: () => Promise<T>): Promise<T> {
  try {
    return await ask();
  } catch (error) {
    if (error instanceof Error && ['TypeError', 'TimeoutError'].includes(error.name)) {
      reportError({ error, text: 'The API did not answer', tags: { kind: 'api-call' } });
    }
    throw error;
  }
}
