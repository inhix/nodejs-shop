import { Inject, Injectable } from '@nestjs/common';
import { LOW_FABRIC_QUANTITY, OVERVIEW_STOCK_ITEMS } from '@shop/contracts';
import type { AdminOverview, OverviewVariant, Sales, User } from '@shop/contracts';

import { BackInStockService } from '../catalog/back-in-stock.service.js';
import { CatalogService } from '../catalog/catalog.service.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { OrdersService } from '../orders/orders.service.js';
import { SalesReader } from '../orders/sales.reader.js';
import { hasPermission } from '../users/permissions.js';
import { AdminOrdersService } from './admin-orders.service.js';

/**
 * What needs a person now (#493). In checkout, like staff's orders, because it puts together what
 * orders, payments, receipts, waybills, stock and the catalog know. The order counts use the
 * order list's own filters, so a count always matches the list it opens.
 */
@Injectable()
export class AdminOverviewService {
  constructor(
    @Inject(AdminOrdersService) private readonly adminOrders: AdminOrdersService,
    @Inject(OrdersService) private readonly orders: OrdersService,
    @Inject(SalesReader) private readonly sales: SalesReader,
    @Inject(InventoryService) private readonly inventory: InventoryService,
    @Inject(CatalogService) private readonly catalog: CatalogService,
    @Inject(BackInStockService) private readonly backInStock: BackInStockService,
  ) {}

  async overview(actor: User): Promise<AdminOverview> {
    const count = async (ids: Promise<string[]>) => (await ids).length;
    const { adminOrders } = this;
    const [paid, confirmed, none, ready, attention, problems, stock, today] = await Promise.all([
      this.orders.countInStatus('paid'),
      this.orders.countInStatus('confirmed'),
      count(adminOrders.idsByWaybill('none')),
      count(adminOrders.idsByWaybill('ready')),
      count(adminOrders.idsByWaybill('attention')),
      adminOrders.problemCounts(),
      this.stock(),
      hasPermission(actor.role, 'reports:read') ? this.today() : null,
    ]);
    return {
      orders: { paid, confirmed },
      waybills: { none, ready, attention },
      problems,
      stock,
      today,
    };
  }

  private async today(): Promise<Sales> {
    const [day] = await this.sales.byDay(1);
    return {
      orders: day?.orders ?? 0,
      amount: { amount: day?.amount ?? 0, currency: 'UAH' },
    };
  }

  /**
   * Variants on sale that run out. One with less than its smallest cut left is sold out; those
   * most people wait for come first (#751).
   */
  private async stock(): Promise<AdminOverview['stock']> {
    // A smallest cut may be longer than what counts as low: nobody can buy a shorter rest (#571).
    const largestCut = await this.catalog.largestMinQuantity();
    const below = await this.inventory.variantsBelow(Math.max(LOW_FABRIC_QUANTITY, largestCut));
    const ids = below.map((level) => level.variantId);
    const [variants, waitingFor] = await Promise.all([
      this.catalog.variantsForStaff(ids),
      this.backInStock.waitingFor(ids),
    ]);
    const low: OverviewVariant[] = [];
    const soldOut: OverviewVariant[] = [];
    for (const { variantId, available } of below) {
      const variant = variants.get(variantId);
      if (variant?.buyable !== true) continue;
      const { productId, productName, sku, attributes, measure, minQuantity } = variant;
      const waiting = waitingFor.get(variantId) ?? 0;
      const item = { productId, productName, sku, attributes, measure, available, waiting };
      if (available < minQuantity) soldOut.push(item);
      else if (measure === 'length' && available < LOW_FABRIC_QUANTITY) low.push(item);
    }
    soldOut.sort((a, b) => b.waiting - a.waiting);
    const list = (items: OverviewVariant[]) => ({
      count: items.length,
      items: items.slice(0, OVERVIEW_STOCK_ITEMS),
    });
    return { low: list(low), soldOut: list(soldOut) };
  }
}
