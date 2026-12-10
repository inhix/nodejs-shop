import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import type { CardPaymentProvider } from '@shop/contracts';

import type { AppConfig } from '../config/config.js';
import { OrdersJobsModule, OrdersModule } from '../orders/orders.module.js';
import { LiqpayProvider } from './liqpay/liqpay.provider.js';
import { MonobankProvider } from './monobank/monobank.provider.js';
import { OrderPaymentsController } from './order-payments.controller.js';
import { PaymentKeysWarmer } from './payment-keys-warmer.js';
import { PaymentReconciliationJob } from './payment-reconciliation.job.js';
import { PAYMENT_PROVIDERS } from './payment-provider.js';
import type { PaymentProvider, PaymentProviders } from './payment-provider.js';
import { PAYMENT_URLS, PaymentsService } from './payments.service.js';
import { WebhooksController } from './webhooks.controller.js';
import type { PaymentUrls } from './payments.service.js';

/** The enabled card providers, built from config; config validation made sure each can be. */
export function paymentProviders(config: AppConfig): PaymentProviders {
  const providers = new Map<CardPaymentProvider, PaymentProvider>();
  for (const name of config.CARD_PAYMENT_PROVIDERS) {
    if (name === 'monobank' && config.MONOBANK_TOKEN !== undefined) {
      providers.set(
        name,
        new MonobankProvider({ baseUrl: config.MONOBANK_API_URL, token: config.MONOBANK_TOKEN }),
      );
    }
    if (
      name === 'liqpay' &&
      config.LIQPAY_PUBLIC_KEY !== undefined &&
      config.LIQPAY_PRIVATE_KEY !== undefined
    ) {
      providers.set(
        name,
        new LiqpayProvider({
          baseUrl: config.LIQPAY_API_URL,
          publicKey: config.LIQPAY_PUBLIC_KEY,
          privateKey: config.LIQPAY_PRIVATE_KEY,
        }),
      );
    }
  }
  return providers;
}

/**
 * Payments (ADR 0019, #169). Global, like the platform module, so checkout can create a COD
 * order's payment record in its own transaction without importing this module's internals.
 */
@Module({})
export class PaymentsModule {
  static forRoot(config: AppConfig): DynamicModule {
    const urls = paymentUrls(config);
    return {
      module: PaymentsModule,
      global: true,
      imports: [OrdersModule],
      controllers: [OrderPaymentsController, WebhooksController],
      providers: [
        PaymentsService,
        PaymentKeysWarmer,
        { provide: PAYMENT_PROVIDERS, useValue: paymentProviders(config) },
        { provide: PAYMENT_URLS, useValue: urls },
      ],
      exports: [PaymentsService],
    };
  }
}

/** Where providers send the customer back and post webhooks; undefined disables card payments. */
function paymentUrls(config: AppConfig): PaymentUrls | undefined {
  return config.PUBLIC_API_URL === undefined || config.STOREFRONT_URL === undefined
    ? undefined
    : { publicApiUrl: config.PUBLIC_API_URL, storefrontUrl: config.STOREFRONT_URL };
}

/**
 * Payments for the worker process (#173): the reconciliation job, and `PaymentsService` for the
 * other modules' jobs. Global, like `PaymentsModule`; no controllers and no key warm-up.
 */
@Module({})
export class PaymentsJobsModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: PaymentsJobsModule,
      global: true,
      imports: [OrdersJobsModule],
      providers: [
        PaymentsService,
        PaymentReconciliationJob,
        { provide: PAYMENT_PROVIDERS, useValue: paymentProviders(config) },
        { provide: PAYMENT_URLS, useValue: paymentUrls(config) },
      ],
      exports: [PaymentsService, PaymentReconciliationJob],
    };
  }
}
