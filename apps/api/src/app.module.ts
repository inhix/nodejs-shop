import { Module, RequestMethod } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import type { DestinationStream } from 'pino';

import type { AppConfig } from './config/config.js';
import { DatabaseModule } from './database/database.module.js';
import { serializeError } from './logging/error-serializer.js';
import { serializeRequest } from './logging/request-serializer.js';
import { HealthController } from './health/health.controller.js';
import { RedisModule } from './redis/redis.module.js';
import { CatalogModule } from './catalog/catalog.module.js';
import { RateLimitModule } from './http/rate-limit/rate-limit.module.js';
import { PlatformModule } from './platform/platform.module.js';
import { StorageModule } from './platform/storage/storage.module.js';
import { UsersModule } from './users/users.module.js';

export const APP_CONFIG = Symbol('APP_CONFIG');

@Module({})
export class AppModule {
  /** `logDestination`: where logs go instead of stdout; tests use it to read them. */
  static forRoot(config: AppConfig, logDestination?: DestinationStream): DynamicModule {
    const pinoOptions = {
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
    return {
      module: AppModule,
      imports: [
        LoggerModule.forRoot({
          // Load balancer health probes would otherwise dominate the logs.
          exclude: [
            { method: RequestMethod.GET, path: 'health/live' },
            { method: RequestMethod.GET, path: 'health/ready' },
          ],
          pinoHttp: logDestination === undefined ? pinoOptions : [pinoOptions, logDestination],
        }),
        DatabaseModule.forRoot(config.DATABASE_URL),
        RedisModule.forRoot(config.REDIS_URL),
        PlatformModule,
        StorageModule.forRoot(config),
        RateLimitModule,
        UsersModule,
        CatalogModule,
      ],
      controllers: [HealthController],
      providers: [{ provide: APP_CONFIG, useValue: config }],
      exports: [APP_CONFIG],
    };
  }
}
