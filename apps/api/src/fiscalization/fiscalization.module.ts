import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';

import { isRealShop } from '../config/config.js';
import type { AppConfig } from '../config/config.js';
import { OrdersJobsModule } from '../orders/orders.module.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';
import type { RedisClient } from '../redis/redis.module.js';
import { CheckboxProvider } from './checkbox/checkbox.provider.js';
import { RedisTokenStore } from './checkbox/token-store.js';
import { FISCAL_PROVIDER } from './fiscal-provider.js';
import type { FiscalProvider } from './fiscal-provider.js';
import { FiscalReceiptsReader } from './fiscal-receipts.reader.js';
import { HandReceiptsService } from './hand-receipts.service.js';
import { FISCAL_SETTINGS, FiscalReceiptsService } from './fiscal-receipts.service.js';
import type { FiscalSettings } from './fiscal-receipts.service.js';
import { CloseShiftJob } from './close-shift.job.js';
import { CodReceiptsService } from './cod-receipts.service.js';
import { CodSaleReceiptJob } from './cod-sale-receipt.job.js';
import { DropCodDraftOnCancelJob } from './drop-cod-draft-on-cancel.job.js';
import { DropCodDraftOnReturnJob } from './drop-cod-draft-on-return.job.js';
import { IssueMissingReceiptsJob } from './issue-missing-receipts.job.js';
import { LateCodReceiptJob } from './late-cod-receipt.job.js';
import { MissingReceiptsService } from './missing-receipts.service.js';
import { RegisterCodDraftJob } from './register-cod-draft.job.js';
import { ReportMissingReceiptsJob } from './report-missing-receipts.job.js';
import { ReturnReceiptJob } from './return-receipt.job.js';
import { ExcessSaleReceiptJob } from './excess-sale-receipt.job.js';
import { SaleReceiptJob } from './sale-receipt.job.js';

/** The register, or undefined without credentials (development, tests): no receipts then. */
export function fiscalProvider(config: AppConfig, redis: RedisClient): FiscalProvider | undefined {
  if (config.CHECKBOX_LICENSE_KEY === undefined || config.CHECKBOX_CASHIER_PIN === undefined) {
    return undefined;
  }
  return new CheckboxProvider({
    baseUrl: config.CHECKBOX_API_URL,
    licenseKey: config.CHECKBOX_LICENSE_KEY,
    cashierPin: config.CHECKBOX_CASHIER_PIN,
    tokens: new RedisTokenStore(redis),
  });
}

export function fiscalSettings(config: AppConfig): FiscalSettings {
  return {
    taxCodes: config.CHECKBOX_TAX_CODES ?? [],
    codReceipts: config.CHECKBOX_COD_RECEIPTS ?? false,
    requireTestRegister: !isRealShop(config),
  };
}

/**
 * Fiscal receipts in the API process: read for the staff order view (#261), and recorded when staff
 * issued one by hand (#433 R3). Only the worker talks to Checkbox.
 */
@Module({
  providers: [FiscalReceiptsReader, HandReceiptsService],
  exports: [FiscalReceiptsReader, HandReceiptsService],
})
export class FiscalizationModule {}

/** Fiscal receipts for the worker process (ADR 0021): the receipt jobs and the nightly close. */
@Module({})
export class FiscalizationJobsModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: FiscalizationJobsModule,
      imports: [OrdersJobsModule],
      providers: [
        FiscalReceiptsService,
        CodReceiptsService,
        MissingReceiptsService,
        SaleReceiptJob,
        RegisterCodDraftJob,
        CodSaleReceiptJob,
        LateCodReceiptJob,
        IssueMissingReceiptsJob,
        ReportMissingReceiptsJob,
        DropCodDraftOnCancelJob,
        DropCodDraftOnReturnJob,
        ExcessSaleReceiptJob,
        ReturnReceiptJob,
        CloseShiftJob,
        {
          provide: FISCAL_PROVIDER,
          inject: [REDIS_CLIENT],
          useFactory: (redis: RedisClient) => fiscalProvider(config, redis),
        },
        { provide: FISCAL_SETTINGS, useValue: fiscalSettings(config) },
      ],
      exports: [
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
      ],
    };
  }
}
