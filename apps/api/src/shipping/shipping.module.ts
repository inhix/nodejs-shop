import { Inject, Injectable, Logger, Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';

import type { AppConfig } from '../config/config.js';
import { JobRunner } from '../platform/queue/job-runner.js';
import { DirectorySyncJob } from './directory-sync.job.js';
import { NovaPoshtaProvider } from './nova-poshta/nova-poshta.provider.js';
import { SHIPPING_PROVIDER } from './shipping-provider.js';
import { ShippingService } from './shipping.service.js';
import { StoreDeliveryController } from './store-delivery.controller.js';
import { StoreDeliveryService } from './store-delivery.service.js';
import type { ShippingProvider } from './shipping-provider.js';

/** The carrier client, or undefined without an API key (development, tests: #241, decision 7). */
export function shippingProvider(config: AppConfig): ShippingProvider | undefined {
  return config.NOVA_POSHTA_API_KEY === undefined
    ? undefined
    : new NovaPoshtaProvider({
        baseUrl: config.NOVA_POSHTA_API_URL,
        apiKey: config.NOVA_POSHTA_API_KEY,
      });
}

/** Shipping for the API (ADR 0020): the delivery picker and checkout's pickup point, from Postgres. */
@Module({
  controllers: [StoreDeliveryController],
  providers: [StoreDeliveryService, ShippingService],
  // What other modules may ask (checkout reads pickup points, #245).
  exports: [ShippingService],
})
export class ShippingModule {}

/**
 * Shipping for the worker process (ADR 0020): the nightly directory sync.
 */
@Module({})
export class ShippingJobsModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: ShippingJobsModule,
      providers: [
        DirectorySyncJob,
        { provide: SHIPPING_PROVIDER, useValue: shippingProvider(config) },
      ],
      exports: [DirectorySyncJob, SHIPPING_PROVIDER],
    };
  }
}

/**
 * Queues a directory sync when the worker starts and the directory is empty (#241, decision 8),
 * so a fresh development database gets branches without waiting for 03:00. Through the queue,
 * not directly: the sync's lock and retries then apply as for the nightly run. A worker startup
 * task (`WorkerLifecycle`): it needs the runner's queues, which exist only once it started.
 */
@Injectable()
export class DirectoryBootstrap {
  private readonly logger = new Logger(DirectoryBootstrap.name);

  constructor(
    @Inject(DirectorySyncJob) private readonly job: DirectorySyncJob,
    @Inject(JobRunner) private readonly runner: JobRunner,
    @Inject(SHIPPING_PROVIDER) private readonly provider: ShippingProvider | undefined,
  ) {}

  async run(): Promise<void> {
    if (this.provider === undefined) return;
    try {
      if (!(await this.job.isEmpty())) return;
      await this.runner.queue(this.job.queue).add(this.job.name, {}, { jobId: FIRST_SYNC_JOB_ID });
      this.logger.log('The delivery directory is empty: queued a first sync');
    } catch (error) {
      // The nightly run still comes; a worker must not fail to start over this.
      this.logger.warn({ err: error }, 'Could not queue the first directory sync');
    }
  }
}

/** One first sync, however many workers start together: BullMQ ignores a repeated job ID. */
export const FIRST_SYNC_JOB_ID = 'shipping.sync_directory.first';
