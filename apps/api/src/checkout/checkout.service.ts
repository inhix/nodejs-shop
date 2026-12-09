import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { CheckoutRequest, PlacedOrderResponse } from '@shop/contracts';

import { CartService } from '../cart/cart.service.js';
import type { CartOwner } from '../cart/cart.service.js';
import { CatalogService } from '../catalog/catalog.service.js';
import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { isUniqueViolation } from '../database/errors.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { ValidationProblemException } from '../http/validation.js';
import { InsufficientStockError, InventoryService } from '../inventory/inventory.service.js';
import { OrdersService } from '../orders/orders.service.js';
import type { PlacedOrder } from '../orders/orders.service.js';
import { PaymentsService } from '../payments/payments.service.js';
import { hashSecretToken } from '../platform/secret-token.js';
import { ukrainianPhone } from './phone.js';

/** #149, decision 6: a card order waits this long for its payment, then the stock is released. */
export const CARD_PAYMENT_WINDOW_MS = 30 * 60 * 1000;

/** #167, decision 4: cash-on-delivery orders a phone may have on their way at once. */
export const MAX_OPEN_COD_ORDERS_PER_PHONE = 2;

const CURRENCY = 'UAH';

/**
 * Checkout (#167): the caller's cart becomes an order. It orchestrates other modules through
 * their services (docs/architecture.md, "Placing an order"): the cart's lines, the catalog's
 * prices now, the order, and the stock reservation, the last three in one transaction.
 */
@Injectable()
export class CheckoutService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(CartService) private readonly cart: CartService,
    @Inject(CatalogService) private readonly catalog: CatalogService,
    @Inject(InventoryService) private readonly inventory: InventoryService,
    @Inject(OrdersService) private readonly orders: OrdersService,
    @Inject(PaymentsService) private readonly payments: PaymentsService,
  ) {}

  async checkout(
    owner: CartOwner,
    idempotencyKey: string,
    request: CheckoutRequest,
  ): Promise<PlacedOrderResponse> {
    // Scoped to the caller, as Stripe scopes keys per account: another caller sending the same
    // key never reaches this order, it just places its own. A guest without a cart token has
    // no cart, so cannot have placed an order either.
    const checkoutKey = scopedKey(owner, idempotencyKey);
    if (checkoutKey !== undefined) {
      const earlier = await this.orders.findByCheckoutKey(checkoutKey);
      if (earlier !== undefined) return this.replay(earlier);
    }

    const phone = ukrainianPhone(request.customer.phone);
    if (phone === undefined) {
      throw new ValidationProblemException([
        {
          in: 'body',
          pointer: '/customer/phone',
          code: 'invalid_phone',
          detail: 'A Ukrainian phone number, e.g. 050 123 45 67.',
        },
      ]);
    }

    const contents = await this.cart.contents(owner);
    if (contents === undefined || contents.lines.length === 0 || checkoutKey === undefined) {
      throw new ProblemException(HttpStatus.BAD_REQUEST, {
        code: 'cart_empty',
        detail: 'The cart is empty.',
      });
    }
    const variantIds = contents.lines.map((line) => line.variantId);
    const [variants, stock] = await Promise.all([
      this.catalog.variantsForOrder(variantIds),
      this.inventory.stockFor(variantIds),
    ]);

    // Decision 2: never drop or shrink a line behind the customer's back.
    const notReady = contents.lines
      .filter((line) => {
        const variant = variants.get(line.variantId);
        const available = stock.get(line.variantId)?.available ?? 0;
        return variant?.buyable !== true || line.quantity > available;
      })
      .map((line) => line.variantId);
    if (notReady.length > 0) {
      throw new ProblemException(HttpStatus.CONFLICT, {
        code: 'cart_not_ready',
        detail: 'Some items are no longer available in that quantity. Update the cart first.',
        extensions: { variantIds: notReady },
      });
    }

    const lines = contents.lines.map((line) => {
      const variant = variants.get(line.variantId);
      // Checked above: every line's variant exists and is buyable.
      if (variant === undefined) throw new Error('Variant vanished between checks');
      if (variant.price.currency !== CURRENCY) throw new Error('Only hryvnia prices are sold');
      return {
        variantId: variant.variantId,
        productName: variant.productName,
        sku: variant.sku,
        attributes: variant.attributes,
        unitPriceAmount: variant.price.amount,
        quantity: line.quantity,
      };
    });
    const subtotal = lines.reduce((sum, line) => sum + line.unitPriceAmount * line.quantity, 0);
    // #149, decision 14: no provider takes a zero payment, and free orders are not a feature.
    if (subtotal === 0) {
      throw new ProblemException(HttpStatus.BAD_REQUEST, {
        code: 'zero_total',
        detail: 'An order needs a total above zero.',
      });
    }

    try {
      const placed = await this.db.transaction(async (tx) => {
        if (request.paymentMethod === 'cod') {
          const open = await this.orders.lockAndCountOpenCodOrders(phone, tx);
          if (open >= MAX_OPEN_COD_ORDERS_PER_PHONE) {
            throw new ProblemException(HttpStatus.CONFLICT, {
              code: 'cod_limit',
              detail: `At most ${String(MAX_OPEN_COD_ORDERS_PER_PHONE)} cash-on-delivery orders can be on their way to one phone. Pay by card, or wait for one to arrive.`,
            });
          }
        }
        const order = await this.orders.placeOrder(
          {
            userId: owner.userId ?? null,
            paymentMethod: request.paymentMethod,
            customer: { name: request.customer.name, email: request.customer.email, phone },
            locale: request.locale,
            lines,
            discountAmount: 0,
            // #149, decision 12: the customer pays Nova Poshta on collection.
            shippingAmount: 0,
            paymentDueAt:
              request.paymentMethod === 'card'
                ? new Date(Date.now() + CARD_PAYMENT_WINDOW_MS)
                : null,
            checkoutKey,
          },
          tx,
        );
        await this.inventory.reserve(order.id, lines, tx);
        // Every order has a payment record (docs/architecture.md, "Cash on delivery"); a card
        // order gets its attempts when the customer pays (#169).
        if (request.paymentMethod === 'cod') {
          await this.payments.createCodPayment(order.id, order.totalAmount, tx);
        }
        await this.cart.removeLines(contents.cartId, variantIds, tx);
        return order;
      });
      return toResponse(placed);
    } catch (error) {
      if (error instanceof InsufficientStockError) {
        throw new ProblemException(HttpStatus.CONFLICT, {
          code: 'insufficient_stock',
          detail: 'Some items sold out while you were checking out. Update the cart and try again.',
          extensions: { variantIds: error.variantIds },
        });
      }
      // The same checkout sent twice at once: the other request placed the order first.
      if (isUniqueViolation(error, 'orders_checkout_key_unique')) {
        const earlier = await this.orders.findByCheckoutKey(checkoutKey);
        if (earlier !== undefined) return this.replay(earlier);
      }
      throw error;
    }
  }

  /** The earlier order, with a fresh token for a guest (decision 3). */
  private async replay(earlier: PlacedOrder): Promise<PlacedOrderResponse> {
    const accessToken = await this.orders.rotateAccessToken(earlier.id);
    return toResponse({ ...earlier, ...(accessToken === undefined ? {} : { accessToken }) });
  }
}

function scopedKey(owner: CartOwner, idempotencyKey: string): string | undefined {
  const scope =
    owner.userId !== undefined
      ? `user:${owner.userId}`
      : owner.guestToken !== undefined
        ? `guest:${hashSecretToken(owner.guestToken)}`
        : undefined;
  return scope === undefined ? undefined : hashSecretToken(`${scope}:${idempotencyKey}`);
}

/** On a repeat, what the order is now: it may have been paid, or switched to COD, since. */
function toResponse(order: PlacedOrder): PlacedOrderResponse {
  return {
    orderId: order.id,
    number: order.number,
    status: order.status,
    paymentMethod: order.paymentMethod,
    total: { amount: order.totalAmount, currency: CURRENCY },
    ...(order.accessToken === undefined ? {} : { accessToken: order.accessToken }),
  };
}
