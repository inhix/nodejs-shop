import type { Instrumentation } from 'next';

/** Runs once when the server starts. Node-only code lives in a separate module (see below). */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { validateConfigOrExit } = await import('./instrumentation-node');
    validateConfigOrExit();
  }
}

/** An error while making a page or answering a request (ADR 0046). Never one of the browser. */
export const onRequestError: Instrumentation.onRequestError = async (error, _request, context) => {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { reportRequestError } = await import('./instrumentation-node');
    reportRequestError(error, context);
  }
};
