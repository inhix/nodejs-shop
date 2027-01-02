import { Module, RequestMethod } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import { createErrorReporter } from '@shop/error-reports';
import { LoggerModule } from 'nestjs-pino';

import { ErrorReportsModule } from './logging/error-reports.module.js';
import type { DestinationStream } from 'pino';

import { AssistantModule } from './assistant/assistant.module.js';
import type { AppConfig } from './config/config.js';
import { DatabaseModule } from './database/database.module.js';
import { pinoOptions } from './logging/pino-options.js';
import { FeedbackModule } from './feedback/feedback.module.js';
import { HealthController } from './health/health.controller.js';
import { RedisModule } from './redis/redis.module.js';
import { CartModule } from './cart/cart.module.js';
import { CatalogKeysModule, CatalogModule } from './catalog/catalog.module.js';
import { CheckoutModule } from './checkout/checkout.module.js';
import { OrdersModule } from './orders/orders.module.js';
import { PaymentsModule } from './payments/payments.module.js';
import { RateLimitModule } from './http/rate-limit/rate-limit.module.js';
import { PlatformModule } from './platform/platform.module.js';
import { StorageModule } from './platform/storage/storage.module.js';
import { SettingsModule } from './settings/settings.module.js';
import { ShippingModule } from './shipping/shipping.module.js';
import { SupportModule } from './support/support.module.js';
import { UsersKeysModule, UsersModule } from './users/users.module.js';

export const APP_CONFIG = Symbol('APP_CONFIG');

@Module({})
export class AppModule {
  /** `logDestination`: where logs go instead of stdout; tests use it to read them. */
  static forRoot(config: AppConfig, logDestination?: DestinationStream): DynamicModule {
    const reporter = createErrorReporter({ ...config, app: 'api' });
    const options = pinoOptions(config, reporter);
    // One object: Nest makes a second instance of a dynamic module for a second one.
    const checkout = CheckoutModule.forRoot(config);
    return {
      module: AppModule,
      imports: [
        ErrorReportsModule.forRoot(reporter),
        LoggerModule.forRoot({
          // Load balancer health probes would otherwise dominate the logs.
          exclude: [
            { method: RequestMethod.GET, path: 'health/live' },
            { method: RequestMethod.GET, path: 'health/ready' },
            { method: RequestMethod.GET, path: 'health/status' },
          ],
          pinoHttp: logDestination === undefined ? options : [options, logDestination],
        }),
        DatabaseModule.forRoot(config.DATABASE_URL),
        RedisModule.forRoot(config.REDIS_URL),
        PlatformModule,
        StorageModule.forRoot(config),
        RateLimitModule,
        UsersKeysModule.forRoot(config),
        UsersModule,
        CatalogKeysModule.forRoot(config),
        CatalogModule,
        CartModule,
        OrdersModule,
        PaymentsModule.forRoot(config),
        checkout,
        ShippingModule.forRoot(config),
        SettingsModule.forRoot(config),
        SupportModule,
        FeedbackModule.forRoot(config),
        AssistantModule.forRoot(config, checkout),
      ],
      controllers: [HealthController],
      providers: [{ provide: APP_CONFIG, useValue: config }],
      exports: [APP_CONFIG],
    };
  }
}
