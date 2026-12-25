import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import type { CardPaymentProvider } from '@shop/contracts';

import type { AppConfig } from '../config/config.js';
import { OrdersJobsModule, OrdersModule } from '../orders/orders.module.js';
import { LiqpayProvider } from './liqpay/liqpay.provider.js';
import { MonobankProvider } from './monobank/monobank.provider.js';
import { OrderPaymentsController } from './order-payments.controller.js';
import { PaymentKeysWarmer } from './payment-keys-warmer.js';
import { OutsideRefundsJob } from './outside-refunds.job.js';
import { PaymentRetiredInvoiceJob } from './payment-retired-invoice.job.js';
import { PaymentReconciliationJob } from './payment-reconciliation.job.js';
import { OFFERED_PROVIDERS, PAYMENT_PROVIDERS } from './payment-provider.js';
import type { OfferedProviders, PaymentProvider, PaymentProviders } from './payment-provider.js';
import { PAYMENT_URLS, PaymentsService } from './payments.service.js';
import { PayoutCheckJob } from './payout-check.job.js';
import { PaymentStatesReader } from './pending-payment-states.js';
import { PENDING_PAYMENT_STATES } from '../orders/order-payment-state.js';
import { RefundExcessJob } from './refund-excess.job.js';
import { RefundMissingJob } from './refund-missing.job.js';
import { RefundJob } from './refund.job.js';
import { RequestRefundJob } from './request-refund.job.js';
import { RefundsService } from './refunds.service.js';
import { WebhooksController } from './webhooks.controller.js';
import type { PaymentUrls } from './payments.service.js';

/**
 * A client for every card provider with credentials, offered or not (#181 G4): a provider taken
 * off `CARD_PAYMENT_PROVIDERS` still verifies its webhooks and is still reconciled. Config
 * validation made sure every offered provider has credentials.
 */
export function paymentProviders(config: AppConfig): PaymentProviders {
  const providers = new Map<CardPaymentProvider, PaymentProvider>();
  if (config.MONOBANK_TOKEN !== undefined) {
    providers.set(
      'monobank',
      new MonobankProvider({ baseUrl: config.MONOBANK_API_URL, token: config.MONOBANK_TOKEN }),
    );
  }
  if (config.LIQPAY_PUBLIC_KEY !== undefined && config.LIQPAY_PRIVATE_KEY !== undefined) {
    providers.set(
      'liqpay',
      new LiqpayProvider({
        baseUrl: config.LIQPAY_API_URL,
        publicKey: config.LIQPAY_PUBLIC_KEY,
        privateKey: config.LIQPAY_PRIVATE_KEY,
      }),
    );
  }
  return providers;
}

/** The providers a customer may choose for a new attempt. */
function offeredProviders(config: AppConfig): OfferedProviders {
  return new Set(config.CARD_PAYMENT_PROVIDERS);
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
        RefundsService,
        PaymentKeysWarmer,
        { provide: PENDING_PAYMENT_STATES, useClass: PaymentStatesReader },
        { provide: PAYMENT_PROVIDERS, useValue: paymentProviders(config) },
        { provide: PAYMENT_URLS, useValue: urls },
        { provide: OFFERED_PROVIDERS, useValue: offeredProviders(config) },
      ],
      exports: [PaymentsService, RefundsService, PENDING_PAYMENT_STATES],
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
        RefundsService,
        { provide: PENDING_PAYMENT_STATES, useClass: PaymentStatesReader },
        PaymentReconciliationJob,
        PayoutCheckJob,
        OutsideRefundsJob,
        PaymentRetiredInvoiceJob,
        RequestRefundJob,
        RefundJob,
        RefundMissingJob,
        RefundExcessJob,
        { provide: PAYMENT_PROVIDERS, useValue: paymentProviders(config) },
        { provide: PAYMENT_URLS, useValue: paymentUrls(config) },
        { provide: OFFERED_PROVIDERS, useValue: offeredProviders(config) },
      ],
      exports: [
        PaymentsService,
        RefundsService,
        PENDING_PAYMENT_STATES,
        RefundExcessJob,
        PaymentReconciliationJob,
        PayoutCheckJob,
        OutsideRefundsJob,
        PaymentRetiredInvoiceJob,
        RequestRefundJob,
        RefundJob,
        RefundMissingJob,
      ],
    };
  }
}
