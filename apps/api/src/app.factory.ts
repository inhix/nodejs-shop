import type { IncomingMessage } from 'node:http';

import type { DynamicModule } from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Logger } from 'nestjs-pino';

import { AppModule } from './app.module.js';
import type { AppConfig } from './config/config.js';
import { registerApiDocs } from './http/api-docs.js';
import { ProblemDetailsFilter } from './http/problem-details.filter.js';
import { REQUEST_ID_HEADER, resolveRequestId } from './http/request-id.js';
import { ResponseSchemaInterceptor } from './http/response-schema.js';

/**
 * Builds a fully configured app without listening, so tests can use `inject()`.
 * Tests may pass a root module that adds test-only controllers around `AppModule`.
 */
export async function createApp(
  config: AppConfig,
  rootModule: DynamicModule = AppModule.forRoot(config),
): Promise<NestFastifyApplication> {
  const adapter = new FastifyAdapter({
    genReqId: (req: IncomingMessage) => resolveRequestId(req.headers[REQUEST_ID_HEADER]),
  });
  adapter.getInstance().addHook('onRequest', async (request, reply) => {
    void reply.header(REQUEST_ID_HEADER, request.id);
  });

  const app = await NestFactory.create<NestFastifyApplication>(
    rootModule,
    adapter,
    // Nest types these options as a class, so a plain object literal trips this rule.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- plain options object
    { bufferLogs: true },
  );
  app.useLogger(app.get(Logger));
  app.useGlobalFilters(new ProblemDetailsFilter());
  app.useGlobalInterceptors(new ResponseSchemaInterceptor(app.get(Reflector)));
  if (config.API_DOCS_ENABLED) await registerApiDocs(app);
  // Lets ECS stop the task gracefully: in-flight requests finish on SIGTERM.
  app.enableShutdownHooks();
  return app;
}
