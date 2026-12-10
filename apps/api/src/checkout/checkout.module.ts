import { Module } from '@nestjs/common';

import { CartModule } from '../cart/cart.module.js';
import { CatalogModule } from '../catalog/catalog.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { OrdersJobsModule, OrdersModule } from '../orders/orders.module.js';
import { CheckoutService } from './checkout.service.js';
import { OrderActionsService } from './order-actions.service.js';
import { OrderExpiryJob } from './order-expiry.job.js';
import { StoreOrderActionsController } from './store-order-actions.controller.js';
import { StoreCheckoutController } from './store-checkout.controller.js';

/**
 * Checkout (#167): orchestrates the cart, catalog, inventory, orders and payments through their
 * services, at checkout and for what the customer may do to an order afterwards (#174).
 * It owns no tables yet; discount codes come in Phase 4 (docs/architecture.md).
 */
@Module({
  imports: [CartModule, CatalogModule, InventoryModule, OrdersModule],
  controllers: [StoreCheckoutController, StoreOrderActionsController],
  providers: [CheckoutService, OrderActionsService],
})
export class CheckoutModule {}

/**
 * Checkout's jobs for the worker process (#173): the expiry job needs orders, inventory and
 * payments together. `PaymentsService` comes from the global `PaymentsJobsModule`.
 */
@Module({
  imports: [InventoryModule, OrdersJobsModule],
  providers: [OrderExpiryJob],
  exports: [OrderExpiryJob],
})
export class CheckoutJobsModule {}
