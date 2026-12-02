import { Module } from '@nestjs/common';

import { AdminCategoriesController } from './admin-categories.controller.js';
import { AdminCategoriesService } from './admin-categories.service.js';

/** The catalog: categories now; products and variants in 2g-2 (#73). */
@Module({
  controllers: [AdminCategoriesController],
  providers: [AdminCategoriesService],
})
export class CatalogModule {}
