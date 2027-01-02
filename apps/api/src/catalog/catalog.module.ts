import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';

import type { AppConfig } from '../config/config.js';
import { TokenSealer } from '../platform/sealed-token.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { OrdersJobsModule } from '../orders/orders.module.js';
import { AdminCategoriesController } from './admin-categories.controller.js';
import { AdminCategoriesService } from './admin-categories.service.js';
import { AdminImagesController } from './admin-images.controller.js';
import { AdminImagesService } from './admin-images.service.js';
import {
  AdminBulkProductsController,
  AdminProductsController,
  AdminVariantsController,
} from './admin-products.controller.js';
import { AdminProductsService } from './admin-products.service.js';
import { BulkProductsService } from './bulk-products.service.js';
import { AdminSearchesController } from './admin-searches.controller.js';
import { BackInStockJob, BackInStockRetentionJob } from './back-in-stock.job.js';
import { BackInStockModule } from './back-in-stock.module.js';
import { BACK_IN_STOCK_SEALER } from './back-in-stock.service.js';
import { CatalogService } from './catalog.service.js';
import { StoreBackInStockController } from './store-back-in-stock.controller.js';
import { StoreCatalogController } from './store-catalog.controller.js';
import { StoreCatalogService } from './store-catalog.service.js';
import { DetailsTemplatesController } from './details-templates.controller.js';
import { DetailsTemplatesService } from './details-templates.service.js';
import { ImageUploadsService } from './image-uploads.service.js';
import { ImageSweepJob } from './image-sweep.job.js';
import {
  PopularSearchesService,
  SEARCH_VISITOR_KEY,
  searchVisitorKey,
} from './popular-searches.service.js';
import { PopularFabricsJob } from './popular-fabrics.job.js';
import { PhotoSizesJob } from './photo-sizes.job.js';
import { ProductRatings } from './product-ratings.service.js';
import { RunningOutReader } from './running-out.reader.js';
import { RefreshShopJob, RefreshShopSettingsJob, RefreshShopStockJob } from './refresh-shop.job.js';
import { SaleDaysJob } from './sale-days.job.js';
import { SearchCleanupJob } from './search-cleanup.job.js';
import { SHOP_REFRESH, ShopRefresher } from './shop-refresher.js';
import type { ShopRefreshSettings } from './shop-refresher.js';
import { TextImagesController } from './text-images.controller.js';
import { TextImagesService } from './text-images.service.js';

/**
 * The catalog: staff management of categories (#72), products and variants (#73), images (#84,
 * #392), templates for details (#719); the storefront's read API (#80); `CatalogService` for other modules (#159).
 */
@Module({
  imports: [InventoryModule, BackInStockModule],
  controllers: [
    AdminCategoriesController,
    AdminProductsController,
    AdminBulkProductsController,
    AdminVariantsController,
    AdminImagesController,
    AdminSearchesController,
    TextImagesController,
    DetailsTemplatesController,
    StoreCatalogController,
    StoreBackInStockController,
  ],
  providers: [
    AdminCategoriesService,
    AdminProductsService,
    BulkProductsService,
    AdminImagesService,
    ImageUploadsService,
    TextImagesService,
    DetailsTemplatesService,
    StoreCatalogService,
    PopularSearchesService,
    CatalogService,
    RunningOutReader,
    ProductRatings,
  ],
  // What other modules may read from the catalog (the cart now, checkout later).
  exports: [
    CatalogService,
    ProductRatings,
    RunningOutReader,
    AdminProductsService,
    BackInStockModule,
  ],
})
export class CatalogModule {}

/** The catalog's secrets, global so that `CatalogModule` stays importable without a config. */
@Module({})
export class CatalogKeysModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: CatalogKeysModule,
      global: true,
      providers: [
        { provide: SEARCH_VISITOR_KEY, useValue: searchVisitorKey(config.ORDER_TOKEN_KEY) },
        {
          provide: BACK_IN_STOCK_SEALER,
          useValue: TokenSealer.fromBase64(config.ORDER_TOKEN_KEY, config.ORDER_TOKEN_KEY_PREVIOUS),
        },
      ],
      exports: [SEARCH_VISITOR_KEY, BACK_IN_STOCK_SEALER],
    };
  }
}

/**
 * The catalog's jobs, for the worker process: the image sweep (#179) and the search counts'
 * clean-up (#395) daily, the popular fabrics (#408) hourly, what is back in stock
 * (#751) every two minutes, smaller photo sizes (#648) every
 * minute, and the storefront's refresh after staff's changes, orders (#643, #685) and the days
 * sales start and end (#752). `OBJECT_STORAGE`
 * comes from the global `StorageModule`.
 */
@Module({})
export class CatalogJobsModule {
  static forRoot(config: AppConfig): DynamicModule {
    const jobs = [
      ImageSweepJob,
      PhotoSizesJob,
      SearchCleanupJob,
      PopularFabricsJob,
      BackInStockJob,
      BackInStockRetentionJob,
      RefreshShopJob,
      RefreshShopStockJob,
      SaleDaysJob,
      RefreshShopSettingsJob,
    ];
    return {
      module: CatalogJobsModule,
      imports: [OrdersJobsModule, BackInStockModule],
      providers: [
        ...jobs,
        ShopRefresher,
        { provide: SHOP_REFRESH, useValue: shopRefreshSettings(config) },
      ],
      exports: jobs,
    };
  }
}

function shopRefreshSettings(config: AppConfig): ShopRefreshSettings | undefined {
  const { STOREFRONT_URL: storefrontUrl, STOREFRONT_REFRESH_SECRET: secret } = config;
  if (storefrontUrl === undefined || secret === undefined) return undefined;
  return { storefrontUrl, secret };
}
