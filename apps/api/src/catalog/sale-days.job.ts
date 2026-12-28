import { Inject, Injectable } from '@nestjs/common';
import { and, eq, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { productVariants } from './catalog.schema.js';
import { SHOP_DAY } from './sale-price.js';
import { ShopRefresher } from './shop-refresher.js';

/**
 * Shows the new prices right after a sale starts or ends (#752). The prices change by themselves
 * at midnight (ADR 0056): this only saves customers the up to five minutes that the storefront
 * keeps its pages. A minute later, so that it is the new day by the database's clock too.
 */
@Injectable()
export class SaleDaysJob implements JobHandler<Record<string, never>> {
  readonly queue = 'catalog';
  readonly name = 'catalog.refresh_sales';
  readonly schema = z.object({}).strict();
  readonly schedule = { pattern: '1 0 * * *', tz: 'Europe/Kyiv' };

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(ShopRefresher) private readonly shop: ShopRefresher,
  ) {}

  async handle(): Promise<void> {
    const [turned] = await this.db
      .select({ id: productVariants.id })
      .from(productVariants)
      .where(
        and(
          isNull(productVariants.deletedAt),
          or(
            eq(productVariants.saleStartsOn, SHOP_DAY),
            eq(productVariants.saleEndsOn, sql`${SHOP_DAY} - 1`),
          ),
        ),
      )
      .limit(1);
    if (turned !== undefined) await this.shop.everything();
  }
}
