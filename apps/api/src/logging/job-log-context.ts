import type { PinoLogger } from 'nestjs-pino';

import type { JobLogContext } from '../platform/queue/job-runner.js';

/**
 * A job's log context in the worker (ADR 0018): a pino child logger with the job's bindings,
 * which nestjs-pino uses for every Nest `Logger` call made while the job runs, the way pino-http
 * binds a request to its logger in the API.
 */
export function jobLogContext(logger: PinoLogger): JobLogContext {
  return (bindings, fn) => logger.runInContext(fn, { bindings: { ...bindings } });
}
