import { Module } from '@nestjs/common';

import { InventoryService } from './inventory.service.js';

/** Stock levels now; reservations in Phase 3. Other modules use `InventoryService` only. */
@Module({
  providers: [InventoryService],
  exports: [InventoryService],
})
export class InventoryModule {}
