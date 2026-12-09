import { Module } from '@nestjs/common';

import { InventoryService } from './inventory.service.js';

/** Stock levels and reservations (#163). Other modules use `InventoryService` only. */
@Module({
  providers: [InventoryService],
  exports: [InventoryService],
})
export class InventoryModule {}
