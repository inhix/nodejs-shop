import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import { createErrorReporter } from '@shop/error-reports';
import { LoggerModule, PinoLogger } from 'nestjs-pino';

import { ErrorReportsModule } from '../logging/error-reports.module.js';
import type { DestinationStream } from 'pino';
import type { Pool } from 'pg';

import { CartCleanupJob } from '../cart/cart-cleanup.job.js';
import { CartJobsModule } from '../cart/cart.module.js';
import { CatalogJobsModule, CatalogKeysModule } from '../catalog/catalog.module.js';
import { ImageSweepJob } from '../catalog/image-sweep.job.js';
import { PhotoSizesJob } from '../catalog/photo-sizes.job.js';
import { BackInStockJob, BackInStockRetentionJob } from '../catalog/back-in-stock.job.js';
import { PopularFabricsJob } from '../catalog/popular-fabrics.job.js';
import {
  RefreshShopJob,
  RefreshShopSettingsJob,
  RefreshShopStockJob,
} from '../catalog/refresh-shop.job.js';
import { SaleDaysJob } from '../catalog/sale-days.job.js';
import { SearchCleanupJob } from '../catalog/search-cleanup.job.js';
import { CheckoutJobsModule } from '../checkout/checkout.module.js';
import { OrderExpiryJob } from '../checkout/order-expiry.job.js';
import { ReleaseDiscountJob } from '../checkout/release-discount.job.js';
import type { AppConfig } from '../config/config.js';
import { DatabaseModule, DRIZZLE, PG_PROBE_POOL } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { FeedbackJobsModule } from '../feedback/feedback.module.js';
import { ReviewCleanupJob } from '../feedback/review-cleanup.job.js';
import { RedrawReviewPhotosJob, SettleReviewPhotosJob } from '../feedback/review-photos.job.js';
import { InventoryJobsModule } from '../inventory/inventory.module.js';
import { ReservedCheckJob } from '../inventory/reserved-check.job.js';
import { jobLogContext } from '../logging/job-log-context.js';
import { pinoOptions } from '../logging/pino-options.js';
import { OrdersJobsModule } from '../orders/orders.module.js';
import { SealedTokenCleanupJob } from '../orders/sealed-token-cleanup.job.js';
import { OutsideRefundsJob } from '../payments/outside-refunds.job.js';
import { PaymentRetiredInvoiceJob } from '../payments/payment-retired-invoice.job.js';
import { PaymentReconciliationJob } from '../payments/payment-reconciliation.job.js';
import { PayoutCheckJob } from '../payments/payout-check.job.js';
import { PaymentsJobsModule } from '../payments/payments.module.js';
import { RefundExcessJob } from '../payments/refund-excess.job.js';
import { RefundMissingJob } from '../payments/refund-missing.job.js';
import { RefundJob } from '../payments/refund.job.js';
import { RequestRefundJob } from '../payments/request-refund.job.js';
import { OutboxRelay } from '../platform/outbox/outbox-relay.js';
import type { OutboxRelayOptions } from '../platform/outbox/outbox-relay.js';
import { OutboxRetentionJob } from '../platform/outbox/outbox-retention.job.js';
import { PlatformModule } from '../platform/platform.module.js';
import { StorageModule } from '../platform/storage/storage.module.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { jobFailureReporter } from '../platform/queue/job-failure-reporter.js';
import { JobFailedAlertJob } from '../notifications/job-failed-alert.job.js';
import { EmailRetentionJob } from '../notifications/email-retention.job.js';
import { LateEmailsJob } from '../notifications/late-emails.job.js';
import { PayoutMismatchAlertJob } from '../notifications/payout-mismatch-alert.job.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import { JobRunner } from '../platform/queue/job-runner.js';
import { REDIS_CLIENT, RedisModule } from '../redis/redis.module.js';
import type { RedisClient } from '../redis/redis.module.js';
import { CompleteDeliveredJob } from '../orders/complete-delivered.job.js';
import { CreateWaybillJob } from '../shipping/create-waybill.job.js';
import { RetryWaybillsJob } from '../shipping/retry-waybills.job.js';
import { ParcelTrackingJob } from '../shipping/parcel-tracking.job.js';
import { DirectorySyncJob } from '../shipping/directory-sync.job.js';
import { DirectoryBootstrap, ShippingJobsModule } from '../shipping/shipping.module.js';
import { FiscalizationJobsModule } from '../fiscalization/fiscalization.module.js';
import { NotificationsJobsModule } from '../notifications/notifications.module.js';
import { BackInStockEmailJob } from '../notifications/back-in-stock-email.job.js';
import { EmailVerificationJob } from '../notifications/email-verification.job.js';
import { PasswordChangedEmailJob } from '../notifications/password-changed-email.job.js';
import { PasswordResetEmailJob } from '../notifications/password-reset-email.job.js';
import { SecondFactorLimitAlertJob } from '../notifications/second-factor-alert.job.js';
import { StaffPasswordAlertJob } from '../notifications/staff-password-alert.job.js';
import { SupportMessageEmailJob } from '../notifications/support-message-email.job.js';
import { SecondFactorEmailJob } from '../notifications/second-factor-email.job.js';
import { OrderPlacedEmailJob } from '../notifications/order-placed-email.job.js';
import {
  ExcessPaymentEmailJob,
  OrderCancelledEmailJob,
  OrderPaidEmailJob,
  OrderRefundedEmailJob,
  OrderRefundPendingEmailJob,
  OrderShippedEmailJob,
  OrderSwitchedToCodEmailJob,
} from '../notifications/order-update-emails.job.js';
import { ParcelLostAlertJob, TrackingStoppedAlertJob } from '../notifications/parcel-alerts.job.js';
import {
  ExcessPaymentAlertJob,
  FiscalReceiptFailedAlertJob,
  FiscalReceiptsOverdueAlertJob,
  ManualRefundAlertJob,
  PartlyRefundedAlertJob,
  RefundFailedAlertJob,
  ReturnedToCardAlertJob,
  RefundWaitingAlertJob,
  ShipmentFailedAlertJob,
  ShipmentNeedsCheckAlertJob,
} from '../notifications/staff-alerts.job.js';
import { CloseShiftJob } from '../fiscalization/close-shift.job.js';
import { ReturnReceiptJob } from '../fiscalization/return-receipt.job.js';
import { CodSaleReceiptJob } from '../fiscalization/cod-sale-receipt.job.js';
import { DropCodDraftOnCancelJob } from '../fiscalization/drop-cod-draft-on-cancel.job.js';
import { DropCodDraftOnReturnJob } from '../fiscalization/drop-cod-draft-on-return.job.js';
import { ExcessSaleReceiptJob } from '../fiscalization/excess-sale-receipt.job.js';
import { IssueMissingReceiptsJob } from '../fiscalization/issue-missing-receipts.job.js';
import { LateCodReceiptJob } from '../fiscalization/late-cod-receipt.job.js';
import { RegisterCodDraftJob } from '../fiscalization/register-cod-draft.job.js';
import { ReportMissingReceiptsJob } from '../fiscalization/report-missing-receipts.job.js';
import { SaleReceiptJob } from '../fiscalization/sale-receipt.job.js';
import { SupportRetentionJob } from '../support/support-retention.job.js';
import { SupportJobsModule } from '../support/support.module.js';
import { SessionCleanupJob } from '../users/session-cleanup.job.js';
import { UsersJobsModule } from '../users/users-jobs.module.js';
import { WorkerHealthServer } from './health-server.js';
import { WorkerHeartbeat } from './heartbeat.js';
import { WorkerLifecycle } from './worker-lifecycle.js';

/** Every job handler the worker runs. Each module's jobs module exports its handlers. */
export const JOB_HANDLERS = Symbol('JOB_HANDLERS');

export interface WorkerModuleOptions {
  /** Where logs go instead of stdout; tests use it to read them. */
  readonly logDestination?: DestinationStream;
  /** Tests shorten how long an idle worker waits before polling again. */
  readonly drainDelaySeconds?: number;
  /** Tests shorten the relay's polling. */
  readonly relay?: OutboxRelayOptions;
}

/**
 * The worker process (ADR 0018): runs queued and scheduled jobs and relays outbox events. No
 * HTTP API, no session guard, no rate limiter; it serves only its own health endpoints.
 */
@Module({})
export class WorkerModule {
  static forRoot(config: AppConfig, options: WorkerModuleOptions = {}): DynamicModule {
    const reporter = createErrorReporter({ ...config, app: 'worker' });
    const logger = pinoOptions(config, reporter);
    return {
      module: WorkerModule,
      imports: [
        ErrorReportsModule.forRoot(reporter),
        LoggerModule.forRoot({
          pinoHttp:
            options.logDestination === undefined ? logger : [logger, options.logDestination],
        }),
        DatabaseModule.forRoot(config.DATABASE_URL),
        // For the readiness check only; jobs get their own connections (queue-redis.ts).
        RedisModule.forRoot(config.REDIS_URL),
        PlatformModule,
        UsersJobsModule,
        CartJobsModule,
        PaymentsJobsModule.forRoot(config),
        CheckoutJobsModule,
        // For its own jobs (sealed-token clean-up); other modules import it for OrdersService.
        OrdersJobsModule,
        StorageModule.forRoot(config),
        CatalogKeysModule.forRoot(config),
        CatalogJobsModule.forRoot(config),
        InventoryJobsModule,
        ShippingJobsModule.forRoot(config),
        FiscalizationJobsModule.forRoot(config),
        SupportJobsModule,
        FeedbackJobsModule,
        NotificationsJobsModule.forRoot(config),
      ],
      providers: [
        OutboxRetentionJob,
        // Listed explicitly (#155, decision 3): a new job is one more entry here. The relay
        // routes outbox events to the handlers in this list that declare `consumes`.
        {
          provide: JOB_HANDLERS,
          inject: [
            SessionCleanupJob,
            OutboxRetentionJob,
            CartCleanupJob,
            OrderExpiryJob,
            ReleaseDiscountJob,
            PaymentReconciliationJob,
            PayoutCheckJob,
            OutsideRefundsJob,
            PaymentRetiredInvoiceJob,
            RequestRefundJob,
            RefundJob,
            RefundMissingJob,
            RefundExcessJob,
            SealedTokenCleanupJob,
            ImageSweepJob,
            PhotoSizesJob,
            SearchCleanupJob,
            PopularFabricsJob,
            BackInStockJob,
            BackInStockRetentionJob,
            RefreshShopJob,
            RefreshShopStockJob,
            SaleDaysJob,
            RefreshShopSettingsJob,
            ReservedCheckJob,
            DirectorySyncJob,
            CreateWaybillJob,
            RetryWaybillsJob,
            ParcelTrackingJob,
            CompleteDeliveredJob,
            SaleReceiptJob,
            ExcessSaleReceiptJob,
            RegisterCodDraftJob,
            CodSaleReceiptJob,
            LateCodReceiptJob,
            IssueMissingReceiptsJob,
            ReportMissingReceiptsJob,
            DropCodDraftOnCancelJob,
            DropCodDraftOnReturnJob,
            ReturnReceiptJob,
            CloseShiftJob,
            OrderPlacedEmailJob,
            OrderPaidEmailJob,
            OrderSwitchedToCodEmailJob,
            OrderShippedEmailJob,
            OrderCancelledEmailJob,
            OrderRefundPendingEmailJob,
            OrderRefundedEmailJob,
            ExcessPaymentEmailJob,
            FiscalReceiptsOverdueAlertJob,
            ParcelLostAlertJob,
            TrackingStoppedAlertJob,
            ExcessPaymentAlertJob,
            ManualRefundAlertJob,
            PartlyRefundedAlertJob,
            RefundFailedAlertJob,
            ReturnedToCardAlertJob,
            RefundWaitingAlertJob,
            FiscalReceiptFailedAlertJob,
            ShipmentFailedAlertJob,
            ShipmentNeedsCheckAlertJob,
            EmailVerificationJob,
            PasswordChangedEmailJob,
            PasswordResetEmailJob,
            SecondFactorEmailJob,
            SecondFactorLimitAlertJob,
            StaffPasswordAlertJob,
            SupportMessageEmailJob,
            BackInStockEmailJob,
            SupportRetentionJob,
            RedrawReviewPhotosJob,
            SettleReviewPhotosJob,
            ReviewCleanupJob,
            LateEmailsJob,
            EmailRetentionJob,
            JobFailedAlertJob,
            PayoutMismatchAlertJob,
          ],
          useFactory: (...handlers: JobHandler[]): JobHandler[] => handlers,
        },
        {
          provide: JobRunner,
          inject: [JOB_HANDLERS, PinoLogger, DRIZZLE, OutboxService],
          useFactory: (
            handlers: JobHandler[],
            pino: PinoLogger,
            db: Database,
            outbox: OutboxService,
          ) =>
            new JobRunner(handlers, {
              redisUrl: config.REDIS_URL,
              drainDelaySeconds: options.drainDelaySeconds,
              logContext: jobLogContext(pino),
              // Staff hear about jobs that ran out of retries (#295).
              onFinalFailure: jobFailureReporter(db, outbox),
            }),
        },
        {
          provide: OutboxRelay,
          inject: [DRIZZLE, JobRunner, JOB_HANDLERS],
          useFactory: (db: Database, runner: JobRunner, handlers: JobHandler[]) =>
            new OutboxRelay(db, runner, handlers, options.relay),
        },
        {
          provide: WorkerLifecycle,
          inject: [JobRunner, OutboxRelay, DirectoryBootstrap],
          useFactory: (runner: JobRunner, relay: OutboxRelay, directory: DirectoryBootstrap) =>
            new WorkerLifecycle(runner, relay, [() => directory.run()]),
        },
        DirectoryBootstrap,
        {
          provide: WorkerHealthServer,
          inject: [PG_PROBE_POOL, REDIS_CLIENT, JobRunner, OutboxRelay],
          useFactory: (pool: Pool, redis: RedisClient, runner: JobRunner, relay: OutboxRelay) =>
            new WorkerHealthServer(pool, redis, runner, relay),
        },
        {
          provide: WorkerHeartbeat,
          inject: [WorkerHealthServer, REDIS_CLIENT],
          useFactory: (health: WorkerHealthServer, redis: RedisClient) =>
            new WorkerHeartbeat(health, redis),
        },
      ],
    };
  }
}
