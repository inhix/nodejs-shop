import { Inject, Injectable } from '@nestjs/common';
import type { AdminOverview, Sales, User } from '@shop/contracts';

import { RunningOutReader } from '../catalog/running-out.reader.js';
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
    @Inject(RunningOutReader) private readonly runningOut: RunningOutReader,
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
      this.runningOut.lists(),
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
}
