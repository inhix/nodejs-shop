import { pino } from 'pino';
import type { DestinationStream, Logger } from 'pino';

import { createErrorReporter, readErrorReportSettings } from '@shop/error-reports';
import type { ErrorReporter } from '@shop/error-reports';

import { serializeError } from './error-serializer.js';
import { reportLoggedErrors } from './report-errors.js';

/** What ended the process: a failed start, or an error nothing else caught. */
export type FatalEvent = 'bootstrap_failed' | 'uncaught_exception' | 'unhandled_rejection';

/** The parts of `process` used here, so tests can pass their own. */
export interface FatalProcess {
  on(event: 'uncaughtException', listener: (error: Error) => void): unknown;
  on(event: 'unhandledRejection', listener: (reason: unknown) => void): unknown;
  exit(code: number): void;
}

/**
 * A logger for the last words of the API and worker processes. It exists before the config is
 * read (an invalid config is itself fatal), so it cannot be the app's logger; it shares that
 * logger's error serializer, which keeps query values and other PII out (#90, #100), and writes
 * JSON lines to stdout the same way. Writes are synchronous, so the line is out before exit.
 */
export function createFatalLogger(
  destination: DestinationStream = pino.destination({ dest: 1, sync: true }),
  reporter?: ErrorReporter,
): Logger {
  return pino(
    {
      serializers: { err: serializeError },
      ...(reporter && { hooks: { logMethod: reportLoggedErrors(reporter) } }),
    },
    destination,
  );
}

/** How long the last report may hold up the exit. */
const LAST_REPORT_MS = 2000;

/**
 * Runs a program until something ends it: logs and reports why (ADR 0046), then exits with 1.
 * Invalid config included: its message lists variable names and reasons, never values.
 */
export async function runProcess(app: 'api' | 'worker', start: () => Promise<unknown>) {
  const reporter = createErrorReporter({ ...readErrorReportSettings(process.env), app });
  const logger = createFatalLogger(undefined, reporter);
  const exit = (code: number) => {
    void reporter.flush(LAST_REPORT_MS).finally(() => process.exit(code));
  };
  handleFatalErrors(logger, process, exit);
  try {
    await start();
  } catch (error) {
    exitOnFatal(logger, 'bootstrap_failed', error, exit);
  }
}

/**
 * Logs why the process is stopping, as one structured line, then exits with code 1.
 * Only errors are logged in full; any other thrown or rejected value (which could be a request
 * object, a config, a token) is logged by its type alone.
 */
export function exitOnFatal(
  logger: Logger,
  event: FatalEvent,
  error: unknown,
  exit: (code: number) => void = (code) => process.exit(code),
): void {
  const details =
    error instanceof Error
      ? { err: error }
      : { thrownType: error === null ? 'null' : typeof error };
  logger.fatal({ event, ...details }, 'Process is exiting after a fatal error');
  exit(1);
}

/**
 * Without these, Node prints a plain-text stack trace to stderr and exits: not JSON, so the log
 * pipeline cannot parse it, and not passed through the serializer that strips query values.
 */
export function handleFatalErrors(
  logger: Logger,
  target: FatalProcess = process,
  exit: (code: number) => void = (code) => {
    target.exit(code);
  },
): void {
  target.on('uncaughtException', (error) => {
    exitOnFatal(logger, 'uncaught_exception', error, exit);
  });
  target.on('unhandledRejection', (reason) => {
    exitOnFatal(logger, 'unhandled_rejection', reason, exit);
  });
}
