import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';

import { CartModule } from '../cart/cart.module.js';
import { CatalogModule } from '../catalog/catalog.module.js';
import type { AppConfig } from '../config/config.js';
import { FiscalizationModule } from '../fiscalization/fiscalization.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { OrdersJobsModule, OrdersModule } from '../orders/orders.module.js';
import { TokenSealer } from '../platform/sealed-token.js';
import { UsersModule } from '../users/users.module.js';
import { AdminAttentionController } from './admin-attention.controller.js';
import { AdminAttentionService } from './admin-attention.service.js';
import { AdminCodBlocksController } from './admin-cod-blocks.controller.js';
import { CodBlocksService } from './cod-blocks.service.js';
import { AdminDiscountCodesController } from './admin-discount-codes.controller.js';
import { AdminDiscountCodesService } from './admin-discount-codes.service.js';
import { AdminOverviewController } from './admin-overview.controller.js';
import { AdminOverviewService } from './admin-overview.service.js';
import { AdminReportsController } from './admin-reports.controller.js';
import { AdminReportsService } from './admin-reports.service.js';
import { AdminOrdersController } from './admin-orders.controller.js';
import { DiscountsService } from './discounts.service.js';
import { StoreDiscountCodesController } from './store-discount-codes.controller.js';
import { AdminOrdersService } from './admin-orders.service.js';
import { CheckoutService, ORDER_TOKEN_SEALER } from './checkout.service.js';
import { LastDeliveryController } from './last-delivery.controller.js';
import { OrderActionsService } from './order-actions.service.js';
import { OrderDeliveryService } from './order-delivery.service.js';
import { OrderExpiryJob } from './order-expiry.job.js';
import { ReleaseDiscountJob } from './release-discount.job.js';
import { StoreOrderActionsController } from './store-order-actions.controller.js';
import { StoreCheckoutController } from './store-checkout.controller.js';

/**
 * Checkout (#167): orchestrates the cart, catalog, inventory, orders and payments through their
 * services, at checkout, for what the customer may do to an order afterwards (#174), and for
 * staff's order actions (#247).
 * It owns no tables yet; discount codes come in Phase 4 (docs/architecture.md).
 */
@Module({})
export class CheckoutModule {
  static forRoot(config: AppConfig): DynamicModule {
    return {
      module: CheckoutModule,
      imports: [
        CartModule,
        CatalogModule,
        InventoryModule,
        OrdersModule,
        FiscalizationModule,
        UsersModule,
      ],
      controllers: [
        StoreCheckoutController,
        StoreOrderActionsController,
        LastDeliveryController,
        AdminOrdersController,
        AdminOverviewController,
        AdminAttentionController,
        AdminReportsController,
        AdminDiscountCodesController,
        StoreDiscountCodesController,
        AdminCodBlocksController,
      ],
      providers: [
        CheckoutService,
        OrderActionsService,
        OrderDeliveryService,
        AdminOrdersService,
        AdminOverviewService,
        AdminAttentionService,
        AdminReportsService,
        AdminDiscountCodesService,
        DiscountsService,
        CodBlocksService,
        // Guest order tokens kept for repeated checkouts (#182 H3).
        {
          provide: ORDER_TOKEN_SEALER,
          useValue: TokenSealer.fromBase64(config.ORDER_TOKEN_KEY, config.ORDER_TOKEN_KEY_PREVIOUS),
        },
      ],
      // The staff's helper reads through them (ADR 0038).
      exports: [AdminOrdersService, AdminOverviewService, AdminAttentionService],
    };
  }
}

/**
 * Checkout's jobs for the worker process (#173): the expiry job needs orders, inventory and
 * payments together. `PaymentsService` comes from the global `PaymentsJobsModule`.
 */
@Module({
  imports: [InventoryModule, OrdersJobsModule],
  providers: [OrderExpiryJob, DiscountsService, ReleaseDiscountJob],
  exports: [OrderExpiryJob, ReleaseDiscountJob],
})
export class CheckoutJobsModule {}
