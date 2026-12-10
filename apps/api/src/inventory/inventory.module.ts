import { Module } from '@nestjs/common';

import { InventoryService } from './inventory.service.js';
import { ReservedCheckJob } from './reserved-check.job.js';

/** Stock levels and reservations (#163). Other modules use `InventoryService` only. */
@Module({
  providers: [InventoryService],
  exports: [InventoryService],
})
export class InventoryModule {}

/** The inventory module's nightly check, for the worker process (#179). */
@Module({
  providers: [ReservedCheckJob],
  exports: [ReservedCheckJob],
})
export class InventoryJobsModule {}
