import { Module } from '@nestjs/common';

import { InventoryModule } from '../inventory/inventory.module.js';
import { AdminCategoriesController } from './admin-categories.controller.js';
import { AdminCategoriesService } from './admin-categories.service.js';
import { AdminProductsController, AdminVariantsController } from './admin-products.controller.js';
import { AdminProductsService } from './admin-products.service.js';
import { StoreCatalogController } from './store-catalog.controller.js';
import { StoreCatalogService } from './store-catalog.service.js';

/** The catalog: staff management of categories (#72), products and variants (#73). */
@Module({
  imports: [InventoryModule],
  controllers: [
    AdminCategoriesController,
    AdminProductsController,
    AdminVariantsController,
    StoreCatalogController,
  ],
  providers: [AdminCategoriesService, AdminProductsService, StoreCatalogService],
})
export class CatalogModule {}
