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
import { ImageUploadsService } from './image-uploads.service.js';
import { ImageSweepJob } from './image-sweep.job.js';

/**
 * The catalog: staff management of categories (#72), products and variants (#73), images (#84,
 * #392); the storefront's read API (#80); `CatalogService` for other modules (#159).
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
    ImageUploadsService,
    StoreCatalogService,
    CatalogService,
  ],
  // What other modules may read from the catalog (the cart now, checkout later).
  exports: [CatalogService],
})
export class CatalogModule {}

/**
 * The catalog's nightly image sweep, for the worker process (#179). `OBJECT_STORAGE` comes from
 * the global `StorageModule`.
 */
@Module({
  providers: [ImageSweepJob],
  exports: [ImageSweepJob],
})
export class CatalogJobsModule {}
