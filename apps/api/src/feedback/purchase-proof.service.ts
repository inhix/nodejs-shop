import { Inject, Injectable } from '@nestjs/common';
import type { Locale, OrderReviews } from '@shop/contracts';
import { and, eq, inArray, ne } from 'drizzle-orm';

import { CatalogService } from '../catalog/catalog.service.js';
import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { OrdersService } from '../orders/orders.service.js';
import type { OrderCaller, OrderOwner, ReceivedOrder } from '../orders/orders.service.js';
import type { TokenSealer } from '../platform/sealed-token.js';
import { productReviews } from './feedback.schema.js';
import { authorKeyOf } from './review-author.js';

export const REVIEW_SEALER = Symbol('REVIEW_SEALER');

const REVIEW_CONTEXT = 'review-of-order';

/**
 * Who really bought a product (ADR 0059): an account's own orders, or a sealed order ID that only
 * the order's page and email hand out. A parcel has to be handed over first, and samples do not
 * count.
 */
@Injectable()
export class PurchaseProof {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(OrdersService) private readonly orders: OrdersService,
    @Inject(CatalogService) private readonly catalog: CatalogService,
    @Inject(REVIEW_SEALER) private readonly sealer: TokenSealer,
  ) {}

  /** The secret part of a link to review what is in this order. */
  tokenFor(orderId: string): string {
    return this.sealer.seal(orderId, REVIEW_CONTEXT);
  }

  /** The account's order with this product, if there is one. */
  async byAccount(owner: OrderOwner, productId: string): Promise<string | undefined> {
    return this.orders.receivedOrderWith(owner, await this.catalog.variantIdsOf(productId));
  }

  /** The sealed order, if it has this product. */
  async byToken(token: string, productId: string): Promise<ReceivedOrder | undefined> {
    const orderId = this.sealer.open(token, REVIEW_CONTEXT);
    if (orderId === undefined) return undefined;
    const order = await this.orders.receivedOrder(orderId);
    if (order === undefined) return undefined;
    return (await this.productIdsOf(order)).includes(productId) ? order : undefined;
  }

  /** What the order's own page offers to review; nothing for anybody else's order. */
  async reviewable(orderId: string, caller: OrderCaller, locale: Locale): Promise<OrderReviews> {
    const order = await this.orders.receivedOrder(orderId, caller);
    if (order === undefined) return { token: null, products: [] };
    const products = await this.notReviewed(order, locale);
    return { token: products.length === 0 ? null : this.tokenFor(order.id), products };
  }

  /** The order's products on sale that its customer has not reviewed yet. */
  private async notReviewed(
    order: ReceivedOrder,
    locale: Locale,
  ): Promise<{ slug: string; name: string }[]> {
    const products = await this.catalog.productsOnSale(await this.productIdsOf(order), locale);
    if (products.length === 0) return [];
    const reviewed = await this.db
      .select({ productId: productReviews.productId })
      .from(productReviews)
      .where(
        and(
          inArray(
            productReviews.productId,
            products.map(({ id }) => id),
          ),
          eq(productReviews.authorKey, authorKeyOf({ kind: 'order', email: order.email })),
          ne(productReviews.status, 'refused'),
        ),
      );
    const done = new Set(reviewed.map(({ productId }) => productId));
    return products.filter(({ id }) => !done.has(id)).map(({ slug, name }) => ({ slug, name }));
  }

  private async productIdsOf(order: ReceivedOrder): Promise<string[]> {
    const variants = await this.catalog.variantsForStaff(order.variantIds);
    return [...new Set([...variants.values()].map(({ productId }) => productId))];
  }
}
