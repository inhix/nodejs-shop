import type { Options } from 'pino-http';

import { createErrorReporter } from '@shop/error-reports';

import type { AppConfig } from '../config/config.js';
import { serializeError } from './error-serializer.js';
import { reportLoggedErrors } from './report-errors.js';
import { serializeRequest } from './request-serializer.js';

/** Pino settings shared by the API and the worker, so both log the same way. */
export function pinoOptions(config: AppConfig, app: 'api' | 'worker'): Options {
  return {
    hooks: { logMethod: reportLoggedErrors(createErrorReporter({ ...config, app })) },
    level: config.LOG_LEVEL,
    // The request ID comes from Fastify (see app.factory.ts); pino-http reuses req.id.
    redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
    // Failed queries carry the values they were sent, and query strings can hold emails or
    // search terms: keep both out of the logs (#90, #100).
    serializers: { err: serializeError, req: serializeRequest },
    ...(config.NODE_ENV === 'development' && {
      transport: { target: 'pino-pretty', options: { singleLine: true } },
    }),
  };
}
