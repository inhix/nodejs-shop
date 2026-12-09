import { Module } from '@nestjs/common';

import { CatalogModule } from '../catalog/catalog.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { AccountCartController } from './account-cart.controller.js';
import { CartCleanupJob } from './cart-cleanup.job.js';
import { CartService } from './cart.service.js';
import { StoreCartController } from './store-cart.controller.js';

/** Guest and customer carts (#159). Reads the catalog and stock through their services. */
@Module({
  imports: [CatalogModule, InventoryModule],
  controllers: [StoreCartController, AccountCartController],
  providers: [CartService],
  exports: [CartService],
})
export class CartModule {}

/** The cart module's background jobs, for the worker process. */
@Module({
  providers: [CartCleanupJob],
  exports: [CartCleanupJob],
})
export class CartJobsModule {}
