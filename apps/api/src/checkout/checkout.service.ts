import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type {
  CheckoutOptions,
  CheckoutRequest,
  FieldError,
  PlacedOrderResponse,
  User,
} from '@shop/contracts';
import { MAX_CART_SAMPLES, quantityFits } from '@shop/contracts';
import { sql } from 'drizzle-orm';

import { CartService } from '../cart/cart.service.js';
import type { CartOwner } from '../cart/cart.service.js';
import { CatalogService } from '../catalog/catalog.service.js';
import { MAX_MONEY_AMOUNT } from '../database/columns.js';
import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { clientKey } from '../http/rate-limit/client-key.js';
import { RATE_LIMITS } from '../http/rate-limit/policies.js';
import { RateLimiter } from '../http/rate-limit/rate-limiter.js';
import { ValidationProblemException } from '../http/validation.js';
import { InsufficientStockError, InventoryService } from '../inventory/inventory.service.js';
import { OrdersService } from '../orders/orders.service.js';
import type { CheckoutOrder, PlacedOrder } from '../orders/orders.service.js';
import { PaymentsService } from '../payments/payments.service.js';
import { TokenSealer } from '../platform/sealed-token.js';
import { hashSecretToken, newSecretToken } from '../platform/secret-token.js';
import { LOCKER_LIMITS } from '../shipping/locker-limits.js';
import { ShippingService } from '../shipping/shipping.service.js';
import { CodBlocksService, codUnavailable } from './cod-blocks.service.js';
import { DiscountsService } from './discounts.service.js';
import { ukrainianPhone } from '../platform/phone.js';
import { recipientName } from './recipient-name.js';

/** #149, decision 6: a card order waits this long for its payment, then the stock is released. */
export const CARD_PAYMENT_WINDOW_MS = 30 * 60 * 1000;

/** #167, decision 4: cash-on-delivery orders a phone may have on their way at once. */
export const MAX_OPEN_COD_ORDERS_PER_PHONE = 2;

/** #182 Q3: card orders one caller (customer, or guest cart) may have waiting for payment. */
export const MAX_UNPAID_CARD_ORDERS = 3;

const CURRENCY = 'UAH';

/** Injection token: seals guest order tokens for repeated checkouts (#182 H3). */
export const ORDER_TOKEN_SEALER = Symbol('ORDER_TOKEN_SEALER');

/** ADR 0034: a parcel of samples left uncollected costs more to send than it earns. */
export const samplesByCardOnly = {
  code: 'cod_not_available_for_samples',
  detail: 'An order of samples alone is paid by card. Pay by card, or add something else.',
} as const;

/** ADR 0020: Nova Poshta disables payment control at its lockers. */
export const lockersByCardOnly = {
  code: 'cod_not_available_at_locker',
  detail: 'Cash on delivery goes to a branch only. Choose a branch, or pay by card.',
} as const;

const cartEmpty = () =>
  new ProblemException(HttpStatus.BAD_REQUEST, {
    code: 'cart_empty',
    detail: 'The cart is empty.',
  });

/**
 * Checkout (#167): the caller's cart becomes an order. It orchestrates other modules through
 * their services (docs/architecture.md, "Placing an order"): the cart's lines, the catalog's
 * prices now, the order, and the stock reservation.
 *
 * Everything after the key lookup runs in one transaction that first locks the checkout key,
 * then the cart (#182 H1-H3): a repeat of the same checkout waits and gets the same order and
 * token; a second checkout from another tab waits and finds the cart already emptied; an edit
 * waits, or is seen. Catalog availability is read under the same lock (#185 J13).
 */
@Injectable()
export class CheckoutService {
  private readonly logger = new Logger(CheckoutService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(CartService) private readonly cart: CartService,
    @Inject(CatalogService) private readonly catalog: CatalogService,
    @Inject(InventoryService) private readonly inventory: InventoryService,
    @Inject(OrdersService) private readonly orders: OrdersService,
    @Inject(PaymentsService) private readonly payments: PaymentsService,
    @Inject(ShippingService) private readonly shipping: ShippingService,
    @Inject(ORDER_TOKEN_SEALER) private readonly sealer: TokenSealer,
    @Inject(RateLimiter) private readonly rateLimiter: RateLimiter,
    @Inject(DiscountsService) private readonly discounts: DiscountsService,
    @Inject(CodBlocksService) private readonly codBlocks: CodBlocksService,
  ) {}

  /**
   * What the storefront may offer at checkout (#310): the same for every caller. Cash on
   * delivery has no switch yet; per-customer limits still answer at checkout.
   */
  options(): CheckoutOptions {
    return { cardProviders: this.payments.offeredProviders(), cashOnDelivery: true };
  }

  async checkout(
    owner: CartOwner,
    idempotencyKey: string,
    request: CheckoutRequest,
    /** `user`: the signed-in customer, if any. */
    client: { readonly ip: string; readonly user: User | undefined },
  ): Promise<PlacedOrderResponse> {
    // Scoped to the caller, as Stripe scopes keys per account: another caller sending the same
    // key never reaches this order, it just places its own. A guest without a cart token has
    // no cart, so cannot have placed an order either.
    const checkoutKey = scopedKey(owner, idempotencyKey);
    if (checkoutKey === undefined) throw cartEmpty();
    const fingerprint = requestFingerprint(request);
    // The common repeat (a retry after a lost response) answers without a transaction.
    const earlier = await this.orders.findByCheckoutKey(checkoutKey);
    if (earlier !== undefined) return this.replay(earlier, checkoutKey, fingerprint);

    const { phone, names } = validCustomer(request);
    // #310: with no card provider to pay through, a card order would hold stock for 30 minutes
    // and never be paid. Refused before any limit, lock or reservation is taken.
    if (request.paymentMethod === 'card' && this.payments.offeredProviders().length === 0) {
      throw new ProblemException(HttpStatus.CONFLICT, {
        code: 'card_payments_unavailable',
        detail: 'Card payments are not available right now. Choose cash on delivery.',
      });
    }

    // The limits below count per cart, account and phone, and a script starts each again with a
    // fresh one. So orders without a confirmed email are also limited per client IP (#423).
    const ipLimit = RATE_LIMITS.unconfirmedOrdersPerIp;
    const ipKey = hasConfirmedEmail(client.user) ? null : clientKey(client.ip);
    const slot = { taken: false };
    let placedNew = false;
    try {
      const outcome = await this.db.transaction(async (tx) => {
        // The same checkout already running (a double submit) holds this lock: wait for it,
        // then answer its order (#182 H2).
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${`checkout:${checkoutKey}`}, 0))`,
        );
        const placedMeanwhile = await this.orders.findByCheckoutKey(checkoutKey, tx);
        if (placedMeanwhile !== undefined)
          return { kind: 'replay', order: placedMeanwhile } as const;

        // Only now, so a repeat never takes a slot; and before the cart and stock are locked, so
        // no other checkout waits for Redis. Given back unless this places a new order (ADR 0016), also when
        // the limit itself refuses.
        if (ipKey !== null) {
          slot.taken = true;
          await this.rateLimiter.consume(ipLimit, ipKey);
        }

        const contents = await this.cart.lockForCheckout(owner, tx);
        if (contents === undefined || contents.lines.length === 0) throw cartEmpty();

        // ADR 0034: only a merge on sign-in can leave more than this; the customer picks.
        const sampleCount = contents.lines.filter((line) => line.kind === 'sample').length;
        if (sampleCount > MAX_CART_SAMPLES) {
          throw new ProblemException(HttpStatus.CONFLICT, {
            code: 'too_many_samples',
            detail: `At most ${String(MAX_CART_SAMPLES)} samples per order. Remove some first.`,
          });
        }
        if (request.paymentMethod === 'cod' && sampleCount === contents.lines.length) {
          throw new ProblemException(HttpStatus.BAD_REQUEST, samplesByCardOnly);
        }

        // #245: only a point customers can pick now; share-locked until the order is in.
        const point = await this.shipping.pointForOrder(request.delivery.pickupPointId, tx);
        if (point === undefined) {
          throw new ProblemException(HttpStatus.CONFLICT, {
            code: 'pickup_point_unavailable',
            detail: 'This pickup point is closed or no longer exists. Choose another one.',
          });
        }
        if (request.paymentMethod === 'cod' && point.kind === 'locker') {
          throw new ProblemException(HttpStatus.BAD_REQUEST, lockersByCardOnly);
        }
        const variantIds = [...new Set(contents.lines.map((line) => line.variantId))];
        const [variants, stock] = await Promise.all([
          this.catalog.variantsForOrder(variantIds, tx, { lockForShare: true }),
          this.inventory.stockFor(variantIds, tx),
        ]);

        // Decision 2: never drop or shrink a line behind the customer's back.
        const notReady = contents.lines
          .filter((line) => {
            const variant = variants.get(line.variantId);
            const available = stock.get(line.variantId)?.available ?? 0;
            if (variant?.buyable !== true) return true;
            // A sample is offered only while a minimum cut could be bought (ADR 0034).
            if (line.kind === 'sample') {
              return variant.samplePrice === null || available < variant.minQuantity;
            }
            // A fabric length off its minimum or step waits for the customer too (ADR 0032).
            return !quantityFits(variant, line.quantity) || line.quantity > available;
          })
          .map((line) => line.variantId);
        if (notReady.length > 0) {
          throw new ProblemException(HttpStatus.CONFLICT, {
            code: 'cart_not_ready',
            detail: 'Some items are no longer available in that quantity. Update the cart first.',
            extensions: { variantIds: [...new Set(notReady)] },
          });
        }

        const lines = contents.lines.map((line) => {
          const variant = variants.get(line.variantId);
          // Checked above: every line's variant exists and is buyable.
          if (variant === undefined) throw new Error('Variant vanished between checks');
          if (variant.price.currency !== CURRENCY) throw new Error('Only hryvnia prices are sold');
          const snapshot = {
            kind: line.kind,
            variantId: variant.variantId,
            productName: variant.productName,
            sku: variant.sku,
            attributes: variant.attributes,
          };
          if (line.kind === 'sample') {
            if (variant.samplePrice === null) throw new Error('Sample price vanished');
            return {
              ...snapshot,
              unitPriceAmount: variant.samplePrice.amount,
              quantity: 1,
              measure: 'piece' as const,
            };
          }
          return {
            ...snapshot,
            unitPriceAmount: variant.price.amount,
            quantity: line.quantity,
            measure: variant.measure,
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
        // #182 H7: more than a money column holds would fail the insert with a 500.
        if (subtotal > MAX_MONEY_AMOUNT) {
          throw new ProblemException(HttpStatus.BAD_REQUEST, {
            code: 'order_too_large',
            detail: 'This order is too large to place at once. Split it into smaller orders.',
          });
        }
        // #293, ADR 0026: one code per order, checked again here with its row locked, so the
        // total limit and "once per customer" (below) hold while checkouts run at the same time.
        const discount =
          request.discountCode === undefined
            ? undefined
            : await this.discounts.evaluate(request.discountCode, subtotal, { tx, lock: true });
        // #245 (C5): the customer must see the total they agree to. Never priced from theirs.
        const total = subtotal - (discount?.amount ?? 0);
        // #249: Nova Poshta takes a locker parcel worth up to 29,000 UAH.
        if (point.kind === 'locker' && total > LOCKER_LIMITS.declaredValue) {
          throw new ProblemException(HttpStatus.BAD_REQUEST, {
            code: 'order_too_valuable_for_locker',
            detail: 'A parcel locker takes orders up to 29,000 UAH. Choose a branch.',
          });
        }
        if (request.expectedTotal.amount !== total || request.expectedTotal.currency !== CURRENCY) {
          throw new ProblemException(HttpStatus.CONFLICT, {
            code: 'price_changed',
            detail: 'The total changed since it was shown. Check the new total and confirm again.',
            extensions: { total: { amount: total, currency: CURRENCY } },
          });
        }
        if (request.paymentMethod === 'card') {
          // #182 H4: an unpaid card order holds its stock for 30 minutes; a few at a time is
          // plenty for a person, and stops a script holding everything. Counted under the cart
          // lock taken above, so two checkouts of one caller count one after the other.
          const unpaid = await this.orders.countUnpaidCardOrders(
            owner.userId !== undefined
              ? { userId: owner.userId }
              : { guestCartTokenHash: hashSecretToken(owner.guestToken ?? '') },
            tx,
          );
          if (unpaid >= MAX_UNPAID_CARD_ORDERS) {
            throw new ProblemException(HttpStatus.CONFLICT, {
              code: 'too_many_unpaid_orders',
              detail: `At most ${String(MAX_UNPAID_CARD_ORDERS)} card orders can wait for payment at once. Pay or cancel one first.`,
            });
          }
        }

        if (request.paymentMethod === 'cod') {
          // #299: staff blocked cash on delivery for this phone or account (also by its email, for
          // who signs out, #423 M7); card still works.
          if (
            await this.codBlocks.isBlocked(
              { phone, userId: owner.userId, email: request.customer.email },
              tx,
            )
          ) {
            throw codUnavailable();
          }
          const open = await this.orders.lockAndCountOpenCodOrders(phone, tx);
          if (open >= MAX_OPEN_COD_ORDERS_PER_PHONE) {
            throw new ProblemException(HttpStatus.CONFLICT, {
              code: 'cod_limit',
              detail: `At most ${String(MAX_OPEN_COD_ORDERS_PER_PHONE)} cash-on-delivery orders can be on their way to one phone. Pay by card, or wait for one to arrive.`,
            });
          }
        }
        // The last refusal, so only an order that would be placed learns whether this phone or
        // email used the code: anyone can type another person's (#423 M2).
        if (discount !== undefined) {
          await this.discounts.refuseUsed(
            discount,
            { userId: owner.userId, phone, email: request.customer.email },
            tx,
          );
        }
        const guestToken = owner.userId === undefined ? newSecretToken() : undefined;
        const order = await this.orders.placeOrder(
          {
            userId: owner.userId ?? null,
            paymentMethod: request.paymentMethod,
            customer: { ...names, email: request.customer.email, phone },
            delivery: { pickupPointId: point.id, snapshot: point.snapshot },
            locale: request.locale,
            lines,
            discountAmount: discount?.amount ?? 0,
            // #149, decision 12: the customer pays Nova Poshta on collection.
            shippingAmount: 0,
            paymentDueAt:
              request.paymentMethod === 'card'
                ? new Date(Date.now() + CARD_PAYMENT_WINDOW_MS)
                : null,
            checkoutKey,
            checkoutFingerprint: fingerprint,
            ...(owner.guestToken !== undefined &&
              owner.userId === undefined && {
                guestCartTokenHash: hashSecretToken(owner.guestToken),
              }),
            ...(guestToken !== undefined && {
              accessToken: { token: guestToken, sealed: this.sealer.seal(guestToken, checkoutKey) },
            }),
          },
          tx,
        );
        // Samples hold no stock (ADR 0034), so an order of samples alone reserves nothing.
        const goods = lines.filter((line) => line.kind === 'product');
        if (goods.length > 0) await this.inventory.reserve(order.id, goods, tx);
        if (discount !== undefined) {
          await this.discounts.redeem(
            discount,
            { id: order.id, userId: owner.userId ?? null },
            { phone, email: request.customer.email },
            tx,
          );
        }
        // Every order has a payment record (docs/architecture.md, "Cash on delivery"); a card
        // order gets its attempts when the customer pays (#169).
        if (request.paymentMethod === 'cod') {
          await this.payments.createCodPayment(order.id, order.totalAmount, tx);
        }
        await this.cart.removeLines(contents.cartId, contents.lines, tx);
        return { kind: 'placed', order } as const;
      });
      placedNew = outcome.kind === 'placed';
      if (outcome.kind === 'replay') return this.replay(outcome.order, checkoutKey, fingerprint);
      // After commit, IDs only (#198 L20): the trail an incident starts from.
      this.logger.log(
        {
          orderId: outcome.order.id,
          number: outcome.order.number,
          paymentMethod: outcome.order.paymentMethod,
        },
        'Order placed',
      );
      return toResponse(outcome.order);
    } catch (error) {
      if (error instanceof InsufficientStockError) {
        throw new ProblemException(HttpStatus.CONFLICT, {
          code: 'insufficient_stock',
          detail: 'Some items sold out while you were checking out. Update the cart and try again.',
          extensions: { variantIds: error.variantIds },
        });
      }
      throw error;
    } finally {
      if (ipKey !== null && slot.taken && !placedNew)
        await this.rateLimiter.release(ipLimit, ipKey);
    }
  }

  /**
   * The earlier order for a repeated key, as it is now, with the token already sent (#182 H3).
   * A different request under the same key is refused (#182 H8), as Stripe does.
   */
  private replay(
    earlier: CheckoutOrder,
    checkoutKey: string,
    fingerprint: string,
  ): PlacedOrderResponse {
    if (earlier.checkoutFingerprint !== null && earlier.checkoutFingerprint !== fingerprint) {
      throw new ProblemException(HttpStatus.UNPROCESSABLE_ENTITY, {
        code: 'idempotency_key_reused',
        detail:
          'This Idempotency-Key was already used for a different checkout. Send a new key for a new checkout.',
      });
    }
    if (!earlier.guest) return toResponse(earlier);
    if (earlier.accessTokenSealed === null) {
      // Cleared a day after the order (#198 L12): a repeat that late answers without a token.
      // Never a new token: it would stop the one the guest holds from working (#182 H3).
      return toResponse(earlier);
    }
    const accessToken = this.sealer.open(earlier.accessTokenSealed, checkoutKey);
    if (accessToken === undefined) {
      // Sealed with a key no longer configured, or damaged: answer without a token rather than
      // replace the guest's (#198 L3). Staff should look: the key was changed without
      // ORDER_TOKEN_KEY_PREVIOUS.
      this.logger.error({ orderId: earlier.id }, 'Sealed order token could not be opened');
      return toResponse(earlier);
    }
    return toResponse({ ...earlier, accessToken });
  }
}

/** Staff accounts are made by the shop, so they count as confirmed. */
function hasConfirmedEmail(user: User | undefined): boolean {
  return user !== undefined && (user.emailVerified || user.role !== 'customer');
}

interface CustomerNames {
  readonly lastName: string;
  readonly firstName: string;
  readonly paternalName: string | null;
}

/**
 * The phone as E.164 and the names as stored, or 400 `validation_error` naming every bad field:
 * `invalid_phone` (#232), `cyrillic_required` (#245).
 */
function validCustomer(request: CheckoutRequest): { phone: string; names: CustomerNames } {
  const errors: FieldError[] = [];
  const phone = ukrainianPhone(request.customer.phone);
  if (phone === undefined) {
    errors.push({
      in: 'body',
      pointer: '/customer/phone',
      code: 'invalid_phone',
      detail: 'A Ukrainian mobile number, e.g. 050 123 45 67.',
    });
  }
  const name = (field: 'lastName' | 'firstName' | 'paternalName', value: string) => {
    const valid = recipientName(value);
    if (valid === undefined) {
      errors.push({
        in: 'body',
        pointer: `/customer/${field}`,
        code: 'cyrillic_required',
        detail: 'In Ukrainian letters, as on the recipient’s ID: Nova Poshta checks it at pickup.',
      });
    }
    return valid ?? '';
  };
  const names = {
    lastName: name('lastName', request.customer.lastName),
    firstName: name('firstName', request.customer.firstName),
    paternalName:
      request.customer.paternalName === undefined
        ? null
        : name('paternalName', request.customer.paternalName),
  };
  if (phone === undefined || errors.length > 0) throw new ValidationProblemException(errors);
  return { phone, names };
}

/**
 * What a checkout asked for, so a repeat with another request is told apart (#182 H8): not the
 * expected total, since a retry after a refreshed total is the same checkout (#245, decision 6).
 */
function requestFingerprint(request: CheckoutRequest): string {
  const phone = ukrainianPhone(request.customer.phone) ?? request.customer.phone;
  const name = (value: string | undefined) =>
    value === undefined ? null : (recipientName(value) ?? value);
  return hashSecretToken(
    JSON.stringify([
      request.paymentMethod,
      name(request.customer.lastName),
      name(request.customer.firstName),
      name(request.customer.paternalName),
      request.customer.email,
      phone,
      request.locale,
      request.delivery.pickupPointId,
      request.discountCode ?? null,
    ]),
  );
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
