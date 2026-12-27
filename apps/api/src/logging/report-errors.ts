import type { LoggerOptions } from 'pino';

import type { ErrorReporter } from '@shop/error-reports';

type LogMethod = NonNullable<NonNullable<LoggerOptions['hooks']>['logMethod']>;

const ERROR_LEVEL = 50;

/**
 * Reports every logged error (ADR 0046), so no place in the code has to remember it. Runs before
 * the serializers, and the line is logged as before.
 */
export function reportLoggedErrors(reporter: ErrorReporter): LogMethod {
  return function (args, method, level) {
    if (level >= ERROR_LEVEL) {
      const details: unknown = args[0];
      // `res`: the request's own line. What caused its 500 has been logged already.
      if (isRecord(details) && !('res' in details)) {
        const inherited: Record<string, unknown> = this.bindings();
        const request = isRecord(inherited.req) ? inherited.req : {};
        reporter.report({
          error: details.err,
          text: ownText(details, args[1]),
          fatal: level > ERROR_LEVEL,
          tags: { requestId: request.id, ...inherited, ...details },
        });
      }
    }
    method.apply(this, args);
  };
}

/**
 * Our own calls name what they log (`{ orderId }`) and give a fixed text. A bare text comes from a
 * library (nestjs-pino then passes only its context) and can quote anything.
 */
function ownText(details: Record<string, unknown>, text: unknown): string | undefined {
  const isOurs = Object.keys(details).some((key) => key !== 'context');
  if (isOurs) return typeof text === 'string' ? text : undefined;
  return `A library logged an error: ${typeof details.context === 'string' ? details.context : 'unnamed'}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
