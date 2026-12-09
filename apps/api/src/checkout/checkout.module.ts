import { Module } from '@nestjs/common';

import { CartModule } from '../cart/cart.module.js';
import { CatalogModule } from '../catalog/catalog.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { OrdersModule } from '../orders/orders.module.js';
import { CheckoutService } from './checkout.service.js';
import { StoreCheckoutController } from './store-checkout.controller.js';

/**
 * Checkout (#167): orchestrates the cart, catalog, inventory and orders through their services.
 * It owns no tables yet; discount codes come in Phase 4 (docs/architecture.md).
 */
@Module({
  imports: [CartModule, CatalogModule, InventoryModule, OrdersModule],
  controllers: [StoreCheckoutController],
  providers: [CheckoutService],
})
export class CheckoutModule {}
