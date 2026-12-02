import { Module } from '@nestjs/common';

import { AdminCategoriesController } from './admin-categories.controller.js';
import { AdminCategoriesService } from './admin-categories.service.js';
import { AdminProductsController, AdminVariantsController } from './admin-products.controller.js';
import { AdminProductsService } from './admin-products.service.js';

/** The catalog: staff management of categories (#72), products and variants (#73). */
@Module({
  controllers: [AdminCategoriesController, AdminProductsController, AdminVariantsController],
  providers: [AdminCategoriesService, AdminProductsService],
})
export class CatalogModule {}
