import { randomUUID } from 'node:crypto';

import fastifyHelmet from '@fastify/helmet';
import { HttpStatus } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { IMAGE_CONTENT_TYPES, MAX_CUSTOMER_PHOTO_BYTES } from '@shop/contracts';
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { Logger } from 'nestjs-pino';

import { AppModule } from './app.module.js';
import type { AppConfig } from './config/config.js';
import { registerApiDocs } from './http/api-docs.js';
import {
  ProblemDetailsFilter,
  ProblemException,
  toProblemDetails,
} from './http/problem-details.filter.js';
import { clientKey } from './http/rate-limit/client-key.js';
import { RATE_LIMITS } from './http/rate-limit/policies.js';
import { RateLimiter } from './http/rate-limit/rate-limiter.js';
import { ResponseSchemaInterceptor } from './http/response-schema.js';
import { FRAMEWORK_ERROR_HEADERS, SECURITY_HEADERS } from './http/security-headers.js';
import { TraceContextInterceptor } from './http/trace-context.interceptor.js';

const REQUEST_ID_HEADER = 'x-request-id';

/**
 * Fastify's `trustProxy` option. A hop count becomes "trust the nearest N hops", which is
 * what proxy-addr does for a number; Fastify's types do not accept the number itself.
 */
export function toTrustProxy(
  setting: AppConfig['TRUST_PROXY'],
): false | string[] | ((address: string, hop: number) => boolean) {
  if (setting === undefined) return false;
  if (typeof setting === 'number') return (_address, hop) => hop < setting;
  return setting;
}

/** The URLs that probes and uptime services call; exact, without a query string. */
const HEALTH_PROBES = new Set(['/health/live', '/health/ready', '/health/status']);

/**
 * Builds a fully configured app without listening, so tests can use `inject()`.
 * Tests may pass a root module that adds test-only controllers around `AppModule`.
 */
export async function createApp(
  config: AppConfig,
  rootModule: DynamicModule = AppModule.forRoot(config),
): Promise<NestFastifyApplication> {
  const adapter = new FastifyAdapter({
    // Always the API's own (#625). A load balancer passes on whatever ID a client sends, and with
    // it a client could reuse another request's and blur an audit trail (#100).
    genReqId: () => randomUUID(),
    // ADR 0014: X-Forwarded-For is believed only from these hops; unset, request.ip is the peer.
    trustProxy: toTrustProxy(config.TRUST_PROXY),
    // Errors Fastify answers itself, before routing (a malformed URL), never reach Nest's
    // filter: answer them as Problem Details with the request ID too (#100), and with the
    // security headers, since helmet's hook does not run for them either.
    frameworkErrors: (error: FastifyError, request: FastifyRequest, reply: FastifyReply) => {
      // A malformed URL is the client's error; anything else Fastify routes here is ours.
      const badUrl = error.code === 'FST_ERR_BAD_URL';
      const status = badUrl ? HttpStatus.BAD_REQUEST : HttpStatus.INTERNAL_SERVER_ERROR;
      const problem = toProblemDetails(
        new ProblemException(status, { detail: badUrl ? 'The URL is malformed.' : undefined }),
        request.url,
        request.id,
      );
      void reply
        .status(status)
        .headers(FRAMEWORK_ERROR_HEADERS)
        .header(REQUEST_ID_HEADER, request.id)
        .header('content-type', 'application/problem+json')
        .send(problem);
    },
  });
  adapter.getInstance().addHook('onRequest', async (request, reply) => {
    void reply.header(REQUEST_ID_HEADER, request.id);
  });

  const app = await NestFactory.create<NestFastifyApplication>(
    rootModule,
    adapter,
    // rawBody: webhooks verify signatures over the exact bytes received (ADR 0019, #171).
    // abortOnError: off, or Nest ends the process itself and nobody reports why (#686 C5).
    // Nest types these options as a class, so a plain object literal trips this rule.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- plain options object
    { bufferLogs: true, rawBody: true, abortOnError: false },
  );
  // Customers' photos arrive as the file itself (ADR 0060); every other body is JSON or a form.
  app.useBodyParser(
    [...IMAGE_CONTENT_TYPES],
    { bodyLimit: MAX_CUSTOMER_PHOTO_BYTES },
    (_request, body, done) => {
      done(null, body);
    },
  );
  app.useLogger(app.get(Logger));
  // Before the rate limiter's hook, so every answer carries the headers, 429s included.
  await app.register(fastifyHelmet, SECURITY_HEADERS);

  // Before routing, so unknown URLs (scanners) count too. The load balancer's health probes
  // (these exact URLs) are never limited; anything else under /health/ is (#98).
  const rateLimiter = app.get(RateLimiter);
  adapter.getInstance().addHook('onRequest', async (request) => {
    if (HEALTH_PROBES.has(request.url)) return;
    await rateLimiter.consume(RATE_LIMITS.perIp, clientKey(request.ip));
  });
  app.useGlobalFilters(new ProblemDetailsFilter());
  app.useGlobalInterceptors(
    new TraceContextInterceptor(),
    new ResponseSchemaInterceptor(app.get(Reflector)),
  );
  if (config.API_DOCS_ENABLED) await registerApiDocs(app);
  // Lets ECS stop the task gracefully: in-flight requests finish on SIGTERM.
  app.enableShutdownHooks();
  return app;
}
