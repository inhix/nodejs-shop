import { Module } from '@nestjs/common';

import { InventoryModule } from '../inventory/inventory.module.js';
import { AdminCategoriesController } from './admin-categories.controller.js';
import { AdminCategoriesService } from './admin-categories.service.js';
import { AdminImagesController } from './admin-images.controller.js';
import { AdminImagesService } from './admin-images.service.js';
import { AdminProductsController, AdminVariantsController } from './admin-products.controller.js';
import { AdminProductsService } from './admin-products.service.js';
import { CatalogService } from './catalog.service.js';
import { StoreCatalogController } from './store-catalog.controller.js';
import { StoreCatalogService } from './store-catalog.service.js';

/**
 * The catalog: staff management of categories (#72), products and variants (#73), images (#84);
 * the storefront's read API (#80); `CatalogService` for other modules (#159).
 */
@Module({
  imports: [InventoryModule],
  controllers: [
    AdminCategoriesController,
    AdminProductsController,
    AdminVariantsController,
    AdminImagesController,
    StoreCatalogController,
  ],
  providers: [
    AdminCategoriesService,
    AdminProductsService,
    AdminImagesService,
    StoreCatalogService,
    CatalogService,
  ],
  // What other modules may read from the catalog (the cart now, checkout later).
  exports: [CatalogService],
})
export class CatalogModule {}
