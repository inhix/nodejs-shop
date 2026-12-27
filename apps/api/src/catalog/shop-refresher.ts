import { Inject, Injectable } from '@nestjs/common';
import { SHOP_REFRESH_PATH } from '@shop/contracts';
import type { ShopRefreshRequest } from '@shop/contracts';
import { inArray } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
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
 * Tells the storefront to forget what it keeps of something that changed (#643, ADR 0008).
 * Forgetting twice only costs the API one more request. Throws when the storefront did not take
 * the message, so that the job is retried until the change shows without it.
 */
@Injectable()
export class ShopRefresher {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(SHOP_REFRESH) private readonly settings: ShopRefreshSettings | undefined,
  ) {}

  /** Whether a message about a change at this time (ISO 8601) is still worth sending. */
  isUseful(occurredAt: string): boolean {
    return (
      this.settings !== undefined && Date.now() - Date.parse(occurredAt) <= REFRESHED_BY_ITSELF_MS
    );
  }

  async everything(): Promise<void> {
    await this.send({ everything: true });
  }

  /** The products' pages, under every address they have or had: any of them may be kept. */
  async products(productIds: readonly string[]): Promise<void> {
    const ids = [...productIds];
    const rows = await this.db
      .select({ slug: products.slug })
      .from(products)
      .where(inArray(products.id, ids))
      .unionAll(
        this.db
          .select({ slug: productOldSlugs.slug })
          .from(productOldSlugs)
          .where(inArray(productOldSlugs.productId, ids)),
      );
    if (rows.length > 0) await this.send({ products: rows.map(({ slug }) => slug) });
  }

  private async send(message: ShopRefreshRequest): Promise<void> {
    if (this.settings === undefined) return;
    const response = await fetch(`${this.settings.storefrontUrl}${SHOP_REFRESH_PATH}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.settings.secret}`,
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
