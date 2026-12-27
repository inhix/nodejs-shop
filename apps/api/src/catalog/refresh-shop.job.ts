import { Inject, Injectable } from '@nestjs/common';
import { SHOP_REFRESH_PATH } from '@shop/contracts';
import type { ShopRefreshRequest } from '@shop/contracts';
import { eq } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { envelopeSchema } from '../platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../platform/outbox/outbox-event.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { catalogChanged } from './catalog.events.js';
import type { CatalogChanged } from './catalog.events.js';
import { productOldSlugs, products } from './catalog.schema.js';

/** Where the storefront takes the message and what it checks; undefined when not set up. */
export const SHOP_REFRESH = Symbol('SHOP_REFRESH');

export interface ShopRefreshSettings {
  readonly storefrontUrl: string;
  readonly secret: string;
}

const TIMEOUT_MS = 5_000;
/** The storefront keeps nothing longer than five minutes; twice that, to be sure. */
export const REFRESHED_BY_ITSELF_MS = 10 * 60 * 1000;

/**
 * Tells the storefront to forget what staff have just changed (#643, ADR 0008), so the next
 * visitor sees it. Idempotent: forgetting twice only costs the API one more request. While the
 * storefront is down the job is retried until the change shows without it.
 */
@Injectable()
export class RefreshShopJob implements JobHandler<EventEnvelope<CatalogChanged>> {
  readonly queue = 'catalog';
  readonly name = 'catalog.refresh_shop';
  readonly consumes = catalogChanged;
  readonly schema = envelopeSchema(catalogChanged);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(SHOP_REFRESH) private readonly settings: ShopRefreshSettings | undefined,
  ) {}

  async handle({ aggregateId, occurredAt, payload }: EventEnvelope<CatalogChanged>): Promise<void> {
    if (this.settings === undefined) return;
    if (Date.now() - Date.parse(occurredAt) > REFRESHED_BY_ITSELF_MS) return;
    // Every product page shows its category, and so do the menus.
    await this.send(
      this.settings,
      payload.kind === 'category'
        ? { everything: true }
        : { products: await this.addressesOf(aggregateId) },
    );
  }

  /** The product's address and its former ones: their pages may be kept too. */
  private async addressesOf(productId: string): Promise<string[]> {
    const rows = await this.db
      .select({ slug: products.slug })
      .from(products)
      .where(eq(products.id, productId))
      .unionAll(
        this.db
          .select({ slug: productOldSlugs.slug })
          .from(productOldSlugs)
          .where(eq(productOldSlugs.productId, productId)),
      );
    return rows.map(({ slug }) => slug);
  }

  private async send(settings: ShopRefreshSettings, message: ShopRefreshRequest): Promise<void> {
    const response = await fetch(`${settings.storefrontUrl}${SHOP_REFRESH_PATH}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${settings.secret}`,
      },
      body: JSON.stringify(message),
      // The secret goes to this address only.
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`The storefront answered HTTP ${String(response.status)} to a refresh`);
    }
  }
}
