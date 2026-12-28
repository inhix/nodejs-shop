import { Module } from '@nestjs/common';

import { InventoryModule } from '../inventory/inventory.module.js';
import { BackInStockService } from './back-in-stock.service.js';

/**
 * The waiting lists of sold-out variants (#751), on their own so that deleting an account and the
 * worker's emails can use them without the whole catalog. Its key is in `CatalogKeysModule`.
 */
@Module({
  imports: [InventoryModule],
  providers: [BackInStockService],
  exports: [BackInStockService],
})
export class BackInStockModule {}
