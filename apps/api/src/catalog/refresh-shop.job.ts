import { Inject, Injectable } from '@nestjs/common';
import { and, inArray, isNull } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { stockMoved } from '../inventory/inventory.events.js';
import type { StockMoved } from '../inventory/inventory.events.js';
import { envelopeSchema } from '../platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../platform/outbox/outbox-event.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { settingsChanged } from '../settings/settings.events.js';
import type { SettingsChanged } from '../settings/settings.events.js';
import { catalogChanged } from './catalog.events.js';
import type { CatalogChanged } from './catalog.events.js';
import { productVariants } from './catalog.schema.js';
import { ShopRefresher } from './shop-refresher.js';

/** Shows customers what staff have just changed, from the next visit on (#643). */
@Injectable()
export class RefreshShopJob implements JobHandler<EventEnvelope<CatalogChanged>> {
  readonly queue = 'catalog';
  readonly name = 'catalog.refresh_shop';
  readonly consumes = catalogChanged;
  readonly schema = envelopeSchema(catalogChanged);

  constructor(@Inject(ShopRefresher) private readonly shop: ShopRefresher) {}

  async handle({ aggregateId, occurredAt, payload }: EventEnvelope<CatalogChanged>): Promise<void> {
    if (!this.shop.isUseful(occurredAt)) return;
    // Every product page shows its category, and so do the menus, which also link to the sales.
    if (payload.kind !== 'product') await this.shop.everything();
    else await this.shop.products([aggregateId]);
  }
}

/** The same after an administrator changed the links, which stand on every page (#685). */
@Injectable()
export class RefreshShopSettingsJob implements JobHandler<EventEnvelope<SettingsChanged>> {
  readonly queue = 'catalog';
  readonly name = 'catalog.refresh_shop_settings';
  readonly consumes = settingsChanged;
  readonly schema = envelopeSchema(settingsChanged);

  constructor(@Inject(ShopRefresher) private readonly shop: ShopRefresher) {}

  async handle({ occurredAt }: EventEnvelope<SettingsChanged>): Promise<void> {
    if (this.shop.isUseful(occurredAt)) await this.shop.everything();
  }
}

/**
 * The same when an order sold something out or brought it back. Other orders change nothing
 * customers see: the shop never says how much is left (#80).
 */
@Injectable()
export class RefreshShopStockJob implements JobHandler<EventEnvelope<StockMoved>> {
  readonly queue = 'catalog';
  readonly name = 'catalog.refresh_shop_stock';
  readonly consumes = stockMoved;
  readonly schema = envelopeSchema(stockMoved);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(ShopRefresher) private readonly shop: ShopRefresher,
  ) {}

  async handle({ occurredAt, payload }: EventEnvelope<StockMoved>): Promise<void> {
    if (!this.shop.isUseful(occurredAt)) return;
    const variants = await this.db
      .select({
        id: productVariants.id,
        productId: productVariants.productId,
        minQuantity: productVariants.minQuantity,
      })
      .from(productVariants)
      .where(
        and(
          inArray(
            productVariants.id,
            payload.variants.map(({ variantId }) => variantId),
          ),
          isNull(productVariants.deletedAt),
        ),
      );
    const minimum = new Map(variants.map((variant) => [variant.id, variant.minQuantity]));
    const turned = new Set(
      payload.variants
        .filter(({ variantId, before, after }) => {
          const least = minimum.get(variantId);
          // In stock means enough for one cut or piece (ADR 0032).
          return least !== undefined && before >= least !== after >= least;
        })
        .map(({ variantId }) => variantId),
    );
    const productIds = variants.filter(({ id }) => turned.has(id)).map((v) => v.productId);
    if (productIds.length > 0) await this.shop.products([...new Set(productIds)]);
  }
}
