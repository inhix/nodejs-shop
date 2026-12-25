import { Inject, Injectable, Logger, Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';

import { OFFICIAL_PROVIDER_URLS } from '../config/config.js';
import type { AppConfig } from '../config/config.js';
import { JobRunner } from '../platform/queue/job-runner.js';
import { DirectorySyncJob } from './directory-sync.job.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { OrdersJobsModule, OrdersModule } from '../orders/orders.module.js';
import {
  AdminBulkShipmentsController,
  AdminShipmentsController,
} from './admin-shipments.controller.js';
import { CreateWaybillJob } from './create-waybill.job.js';
import { NovaPoshtaProvider, OFFICIAL_PRINT_URL } from './nova-poshta/nova-poshta.provider.js';
import { ParcelTrackingJob } from './parcel-tracking.job.js';
import type { NovaPoshtaSender } from './nova-poshta/nova-poshta.provider.js';
import { RetryWaybillsJob } from './retry-waybills.job.js';
import { ShipmentsService } from './shipments.service.js';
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
        // Any other API address is a stand-in, which prints too: a test must not reach the real one.
        ...(config.NOVA_POSHTA_API_URL === OFFICIAL_PROVIDER_URLS.NOVA_POSHTA_API_URL && {
          printUrl: OFFICIAL_PRINT_URL,
        }),
        apiKey: config.NOVA_POSHTA_API_KEY,
        ...(senderOf(config) !== undefined && { sender: senderOf(config) }),
      });
}

/** The shop's sender for waybills, when all of it is configured (#249). */
function senderOf(config: AppConfig): NovaPoshtaSender | undefined {
  const {
    NOVA_POSHTA_SENDER_REF: ref,
    NOVA_POSHTA_SENDER_CONTACT_REF: contactRef,
    NOVA_POSHTA_SENDER_CITY_REF: cityRef,
    NOVA_POSHTA_SENDER_ADDRESS_REF: addressRef,
    NOVA_POSHTA_SENDER_PHONE: phone,
  } = config;
  return ref === undefined ||
    contactRef === undefined ||
    cityRef === undefined ||
    addressRef === undefined ||
    phone === undefined
    ? undefined
    : { ref, contactRef, cityRef, addressRef, phone };
}

/**
 * Shipping for the API (ADR 0020): the delivery picker, checkout's pickup point and staff's
 * waybills. Global, like payments, so checkout and staff order views reach `ShippingService` and
 * `ShipmentsService` without a second copy of this module.
 */
@Module({})
export class ShippingModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: ShippingModule,
      global: true,
      imports: [OrdersModule],
      controllers: [
        StoreDeliveryController,
        AdminShipmentsController,
        AdminBulkShipmentsController,
      ],
      providers: [
        StoreDeliveryService,
        ShippingService,
        ShipmentsService,
        { provide: SHIPPING_PROVIDER, useValue: shippingProvider(config) },
      ],
      exports: [ShippingService, ShipmentsService],
    };
  }
}

/**
 * Shipping for the worker process (ADR 0020): the nightly directory sync, the waybill job and
 * parcel tracking.
 */
@Module({})
export class ShippingJobsModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: ShippingJobsModule,
      // Global, like PaymentsJobsModule: the order emails read the waybill (#265).
      global: true,
      imports: [OrdersJobsModule, InventoryModule],
      providers: [
        DirectorySyncJob,
        ShipmentsService,
        CreateWaybillJob,
        RetryWaybillsJob,
        ParcelTrackingJob,
        { provide: SHIPPING_PROVIDER, useValue: shippingProvider(config) },
      ],
      exports: [
        DirectorySyncJob,
        CreateWaybillJob,
        RetryWaybillsJob,
        ParcelTrackingJob,
        SHIPPING_PROVIDER,
        ShipmentsService,
      ],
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
