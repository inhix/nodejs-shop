import { Inject, Injectable } from '@nestjs/common';
import { REPORT_PRODUCTS } from '@shop/contracts';
import type { Money, SalesReport, SalesReportQuery } from '@shop/contracts';

import { CatalogService } from '../catalog/catalog.service.js';
import { SalesReader } from '../orders/sales.reader.js';

const uah = (amount: number): Money => ({ amount, currency: 'UAH' });

/**
 * Sales over a period (#494), read live: a shop of this size has few enough orders in 90 days.
 * In checkout because orders know the variants sold and only the catalog knows their products.
 */
@Injectable()
export class AdminReportsService {
  constructor(
    @Inject(SalesReader) private readonly reader: SalesReader,
    @Inject(CatalogService) private readonly catalog: CatalogService,
  ) {}

  async sales({ days: period }: SalesReportQuery): Promise<SalesReport> {
    const length = Number(period);
    const [days, products] = await Promise.all([this.reader.byDay(length), this.products(length)]);
    return {
      total: {
        orders: days.reduce((sum, day) => sum + day.orders, 0),
        amount: uah(days.reduce((sum, day) => sum + day.amount, 0)),
      },
      days: days.map(({ day, orders, amount }) => ({ day, orders, amount: uah(amount) })),
      products,
    };
  }

  /** The best sellers: a product's variants together, fabric apart from pieces. */
  private async products(days: number): Promise<SalesReport['products']> {
    const sold = await this.reader.byVariant(days);
    const variants = await this.catalog.variantsForStaff(sold.map((line) => line.variantId));
    const byProduct = new Map<string, SalesReport['products'][number]>();
    for (const { variantId, measure, quantity, amount } of sold) {
      const variant = variants.get(variantId);
      // Never missing: an order line keeps its variant from being removed.
      if (variant === undefined) continue;
      const key = `${variant.productId} ${measure}`;
      const before = byProduct.get(key);
      byProduct.set(key, {
        productId: variant.productDeleted ? null : variant.productId,
        name: variant.productName,
        measure,
        quantity: (before?.quantity ?? 0) + quantity,
        amount: uah((before?.amount.amount ?? 0) + amount),
      });
    }
    return [...byProduct.values()]
      .sort((a, b) => b.amount.amount - a.amount.amount || a.name.localeCompare(b.name, 'uk'))
      .slice(0, REPORT_PRODUCTS);
  }
}
