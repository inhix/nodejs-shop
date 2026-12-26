import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import {
  MAX_CART_LINE_QUANTITY,
  MAX_CART_LINES,
  MAX_CART_SAMPLES,
  MAX_LENGTH_QUANTITY,
  lineTotal,
  maxLineQuantity,
  pricePerMetre,
  quantityFits,
  STEPS_PER_METRE,
} from '@shop/contracts';
import type {
  AddCartItemRequest,
  QuantityRule,
  Cart,
  CartLine,
  CartLineStatus,
  LineKind,
  Locale,
  UpdateCartItemRequest,
} from '@shop/contracts';
import { and, asc, count, eq, gt, inArray, or, sql } from 'drizzle-orm';

import { CatalogService } from '../catalog/catalog.service.js';
import type { CatalogVariant } from '../catalog/catalog.service.js';
import { DRIZZLE } from '../database/database.module.js';
import type { Database, Transaction } from '../database/drizzle.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { clientKey } from '../http/rate-limit/client-key.js';
import { RATE_LIMITS } from '../http/rate-limit/policies.js';
import { RateLimiter } from '../http/rate-limit/rate-limiter.js';
import { hashCartToken, newCartToken } from './cart-token.js';
import { cartItems, carts } from './cart.schema.js';

/** #159, decision 5: a guest cart lives this long after its last change. */
export const GUEST_CART_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * A guest cart's expiry, by the database's clock: lookups and the clean-up job compare with
 * `now()` too, so no two clocks disagree (#182 H11).
 */
function guestCartExpiry() {
  return sql`now() + ${GUEST_CART_LIFETIME_MS} * interval '1 millisecond'`;
}

/** All prices are hryvnias (#112); the subtotal of an empty cart needs a currency too. */
const CURRENCY = 'UAH';

/** Who the cart belongs to: the signed-in customer, or else the guest token if any. */
export interface CartOwner {
  readonly userId?: string;
  readonly guestToken?: string;
}

interface CartRef {
  readonly id: string;
  readonly guest: boolean;
}

const notFound = (detail: string) =>
  new ProblemException(HttpStatus.NOT_FOUND, { code: 'not_found', detail });

const cartLimit = (detail: string) =>
  new ProblemException(HttpStatus.BAD_REQUEST, { code: 'cart_limit', detail });

/** One line of a cart: a variant's own, or its sample's. */
function lineOf(cartId: string, variantId: string, kind: LineKind) {
  return and(
    eq(cartItems.cartId, cartId),
    eq(cartItems.variantId, variantId),
    eq(cartItems.kind, kind),
  );
}

/** The most of one variant in a line, in the variant's own words. */
function lineLimit(variant: QuantityRule): ProblemException {
  return variant.measure === 'length'
    ? cartLimit(
        `At most ${String(MAX_LENGTH_QUANTITY / STEPS_PER_METRE)} m of one fabric per cart.`,
      )
    : cartLimit(`At most ${String(MAX_CART_LINE_QUANTITY)} of one item per cart.`);
}

/**
 * 400 for a fabric length off the variant's minimum or step (ADR 0032); a length over the line
 * limit is `cart_limit` instead, like too many pieces.
 */
function assertQuantityFits(variant: QuantityRule, quantity: number): void {
  if (quantity > maxLineQuantity(variant.measure)) throw lineLimit(variant);
  if (!quantityFits(variant, quantity)) {
    throw new ProblemException(HttpStatus.BAD_REQUEST, {
      code: 'invalid_quantity',
      // 10 cm in each step: the minimum in metres, the step in centimetres.
      detail: `Fabric is sold from ${String(variant.minQuantity / STEPS_PER_METRE)} m in steps of ${String(variant.quantityStep * 10)} cm.`,
    });
  }
}

/**
 * Carts (#159). Every change runs in one transaction with the cart row locked, so two tabs
 * adding at once cannot break the limits. Prices come from the catalog on every read; stock
 * is checked against what is available now, but nothing is reserved (checkout does that).
 *
 * Inside a transaction every query takes `tx`, the other modules' reads too: one that asked the
 * pool for a second connection would wait on itself once enough changes run at once (#425 N1).
 */
@Injectable()
export class CartService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(CatalogService) private readonly catalog: CatalogService,
    @Inject(InventoryService) private readonly inventory: InventoryService,
    @Inject(RateLimiter) private readonly rateLimiter: RateLimiter,
  ) {}

  /** The owner's cart, or an empty one. Reading never creates a cart. */
  async get(owner: CartOwner, locale: Locale): Promise<Cart> {
    const cart = await this.find(owner, this.db);
    return cart === undefined ? emptyCart() : this.view(cart.id, locale);
  }

  /**
   * Adds to the variant's line, creating the cart (and a guest token) when there is none.
   * `clientIp`: a guest's address, for the limit on new guest carts (#198 L14). Customers'
   * carts are not limited: one per account.
   */
  async addItem(
    owner: CartOwner,
    request: AddCartItemRequest,
    locale: Locale,
    clientIp?: string,
  ): Promise<Cart> {
    const variant = (await this.catalog.variantsForCart([request.variantId], locale)).get(
      request.variantId,
    );
    if (!variant?.buyable) {
      throw notFound('No such variant, or it is not on sale.');
    }

    const { cartId, token } = await this.db.transaction(async (tx) => {
      const { cart, token } = await this.findOrCreate(owner, tx, clientIp);

      const [line] = await tx
        .select({ quantity: cartItems.quantity })
        .from(cartItems)
        .where(lineOf(cart.id, request.variantId, 'product'));
      const quantity = (line?.quantity ?? 0) + request.quantity;
      assertQuantityFits(variant, quantity);
      // `>=`, not `===`: a merge may leave more than 50 lines (#161), and then no new variant
      // fits until the customer is back under 50. Lines already in the cart can still change.
      if (line === undefined && (await this.lineCount(cart.id, 'product', tx)) >= MAX_CART_LINES) {
        throw cartLimit(`At most ${String(MAX_CART_LINES)} different items per cart.`);
      }
      await this.requireStock(request.variantId, quantity, tx);

      await tx
        .insert(cartItems)
        .values({ cartId: cart.id, variantId: request.variantId, quantity })
        .onConflictDoUpdate({
          target: [cartItems.cartId, cartItems.variantId, cartItems.kind],
          set: { quantity },
        });
      await this.touch(cart, tx);
      return { cartId: cart.id, token };
    });

    const view = await this.view(cartId, locale);
    return token === undefined ? view : { ...view, cartToken: token };
  }

  /**
   * Puts one sample of the variant in the cart (ADR 0034), beside a line of the variant itself
   * if there is one. Adding it again changes nothing. A sample is offered while the variant could
   * be bought: on sale, with a sample price, and a minimum cut in stock.
   */
  async addSample(
    owner: CartOwner,
    variantId: string,
    locale: Locale,
    clientIp?: string,
  ): Promise<Cart> {
    const variant = (await this.catalog.variantsForCart([variantId], locale)).get(variantId);
    if (!variant?.buyable || variant.samplePrice === null) {
      throw notFound('No such variant, it is not on sale, or it has no samples.');
    }

    const { cartId, token } = await this.db.transaction(async (tx) => {
      const { cart, token } = await this.findOrCreate(owner, tx, clientIp);
      const [line] = await tx
        .select({ id: cartItems.id })
        .from(cartItems)
        .where(lineOf(cart.id, variantId, 'sample'));
      if (line === undefined) {
        // `>=`: a merge may leave more, as for product lines.
        if ((await this.lineCount(cart.id, 'sample', tx)) >= MAX_CART_SAMPLES) {
          throw cartLimit(`At most ${String(MAX_CART_SAMPLES)} samples per cart.`);
        }
        await this.requireStock(variantId, variant.minQuantity, tx);
        await tx
          .insert(cartItems)
          .values({ cartId: cart.id, variantId, kind: 'sample', quantity: 1 });
      }
      await this.touch(cart, tx);
      return { cartId: cart.id, token };
    });

    const view = await this.view(cartId, locale);
    return token === undefined ? view : { ...view, cartToken: token };
  }

  /** Sets a line's quantity; 404 when the variant is not in the cart. */
  async updateItem(
    owner: CartOwner,
    variantId: string,
    request: UpdateCartItemRequest,
    locale: Locale,
  ): Promise<Cart> {
    const cartId = await this.db.transaction(async (tx) => {
      const { cart, quantity } = await this.requireLine(owner, variantId, 'product', tx);
      const variant = (await this.catalog.variantsForCart([variantId], locale, tx)).get(variantId);
      // A cart line's variant always exists: variants are never hard-deleted (FK RESTRICT).
      if (variant === undefined) throw notFound('No such variant, or it is not on sale.');
      // Any quantity must fit the variant's line limit, minimum and step (ADR 0032).
      assertQuantityFits(variant, request.quantity);
      // Lowering a quantity is otherwise always allowed, even if the line is still short
      // afterwards (it stays flagged); only raising it must be for an item still on sale
      // (#182 H10), as adding one is, and fit what is in stock.
      if (request.quantity > quantity) {
        if (!variant.buyable) throw notFound('No such variant, or it is not on sale.');
        await this.requireStock(variantId, request.quantity, tx);
      }
      await tx
        .update(cartItems)
        .set({ quantity: request.quantity })
        .where(lineOf(cart.id, variantId, 'product'));
      await this.touch(cart, tx);
      return cart.id;
    });
    return this.view(cartId, locale);
  }

  /** Removes a line; 404 when the cart has no such line of the variant. */
  async removeItem(
    owner: CartOwner,
    variantId: string,
    locale: Locale,
    kind: LineKind = 'product',
  ): Promise<Cart> {
    const cartId = await this.db.transaction(async (tx) => {
      const { cart } = await this.requireLine(owner, variantId, kind, tx);
      await tx.delete(cartItems).where(lineOf(cart.id, variantId, kind));
      await this.touch(cart, tx);
      return cart.id;
    });
    return this.view(cartId, locale);
  }

  /**
   * The cart's lines for checkout (#167): which variants and how many, oldest first, with the
   * cart's ID. Undefined when the owner has no cart. Prices and stock are checkout's to read.
   *
   * Locks the cart row until `tx` ends, as every other cart write does, so a second checkout
   * from another tab or an edit waits and then sees what this one left (#182 H1).
   */
  async lockForCheckout(
    owner: CartOwner,
    tx: Transaction,
  ): Promise<
    { cartId: string; lines: { variantId: string; kind: LineKind; quantity: number }[] } | undefined
  > {
    const cart = await this.find(owner, tx, { lock: true });
    if (cart === undefined) return undefined;
    const lines = await tx
      .select({
        variantId: cartItems.variantId,
        kind: cartItems.kind,
        quantity: cartItems.quantity,
      })
      .from(cartItems)
      .where(eq(cartItems.cartId, cart.id))
      .orderBy(asc(cartItems.createdAt), asc(cartItems.id));
    return { cartId: cart.id, lines };
  }

  /**
   * Removes these lines once their order is placed, in checkout's transaction (#167). Only those: a line added in another tab meanwhile stays in the cart.
   */
  async removeLines(
    cartId: string,
    lines: readonly { variantId: string; kind: LineKind }[],
    tx: Transaction,
  ): Promise<void> {
    if (lines.length === 0) return;
    await tx
      .delete(cartItems)
      .where(or(...lines.map((line) => lineOf(cartId, line.variantId, line.kind))));
  }

  /** Deletes the customer's cart, with their account and in its transaction (#597). */
  async deleteOf(userId: string, tx: Transaction): Promise<void> {
    await tx.delete(carts).where(eq(carts.userId, userId));
  }

  /**
   * Moves the guest's cart into the customer's, after sign-in (#161). Each guest line is added
   * to the customer's cart, the same variant adding up to at most 99; then the guest cart is
   * deleted. A sample in both carts stays one sample (ADR 0034). Every line is kept, even past 50
   * lines or 10 samples (decision 1): those limits apply to adding. Stock is not checked; short
   * lines are flagged on read. Without a (valid, unexpired) guest cart nothing happens, so the
   * call is safe to repeat.
   */
  async merge(userId: string, guestToken: string | undefined, locale: Locale): Promise<Cart> {
    const customer: CartOwner = { userId };
    const guest: CartOwner = guestToken === undefined ? {} : { guestToken };
    // Nothing to merge: no cart is created, as for a read.
    if ((await this.find(guest, this.db)) === undefined) return this.get(customer, locale);

    const cartId = await this.db.transaction(async (tx) => {
      // The customer's cart exists before both are locked. Copying lines (rather than handing
      // the guest cart over) stays correct if the customer's first add creates one meanwhile.
      await tx.insert(carts).values({ userId }).onConflictDoNothing();
      // Both carts, locked in ID order so two merges, or a merge and an add, cannot deadlock. A
      // merge that waited on another finds the guest cart deleted and merges nothing.
      const rows = await tx
        .select({ id: carts.id, userId: carts.userId })
        .from(carts)
        .where(
          or(
            eq(carts.userId, userId),
            and(
              eq(carts.guestTokenHash, hashCartToken(guestToken ?? '')),
              gt(carts.expiresAt, sql`now()`),
            ),
          ),
        )
        .orderBy(asc(carts.id))
        .for('update');
      const target = rows.find((row) => row.userId === userId);
      const source = rows.find((row) => row.userId === null);
      if (target === undefined) throw new Error('Customer cart missing after insert');
      if (source === undefined) return target.id;

      // Oldest guest lines first, so they keep their order after the customer's.
      await tx.execute(sql`
        INSERT INTO cart_items (cart_id, variant_id, kind, quantity)
        SELECT ${target.id}::uuid, g.variant_id, g.kind, g.quantity
        FROM cart_items g
        WHERE g.cart_id = ${source.id}::uuid
        ORDER BY g.created_at, g.id
        ON CONFLICT (cart_id, variant_id, kind) DO UPDATE
        SET quantity = CASE cart_items.kind
              WHEN 'sample' THEN 1
              ELSE LEAST(cart_items.quantity + EXCLUDED.quantity, ${MAX_LENGTH_QUANTITY})
            END,
            updated_at = now()`);
      // The SQL above caps at the larger, fabric limit (the cart may not read catalog tables);
      // pieces come back down to theirs here. A fabric sum off its step shows `invalid_quantity`.
      await this.capPieceLines(target.id, tx);
      // Its lines go with it (ON DELETE CASCADE); the guest token now finds nothing.
      await tx.delete(carts).where(eq(carts.id, source.id));
      await this.touch({ id: target.id, guest: false }, tx);
      return target.id;
    });
    return this.view(cartId, locale);
  }

  /**
   * The signed-in customer's cart, or else the guest's (unexpired) cart. The guest token is
   * ignored for a signed-in customer: merging is a separate, explicit call (#159, decision 6).
   */
  private async find(
    owner: CartOwner,
    executor: Database | Transaction,
    options: { lock?: boolean } = {},
  ): Promise<CartRef | undefined> {
    let where;
    if (owner.userId !== undefined) where = eq(carts.userId, owner.userId);
    else if (owner.guestToken !== undefined) {
      where = and(
        eq(carts.guestTokenHash, hashCartToken(owner.guestToken)),
        gt(carts.expiresAt, sql`now()`),
      );
    } else return undefined;
    const query = executor.select({ id: carts.id, userId: carts.userId }).from(carts).where(where);
    const [row] = options.lock === true ? await query.for('update') : await query;
    return row === undefined ? undefined : { id: row.id, guest: row.userId === null };
  }

  private async create(
    owner: CartOwner,
    tx: Transaction,
    clientIp?: string,
  ): Promise<{ cart: CartRef; token: string | undefined }> {
    if (owner.userId !== undefined) {
      // Two first adds at once: one inserts, the other finds that row.
      await tx.insert(carts).values({ userId: owner.userId }).onConflictDoNothing();
      const cart = await this.find(owner, tx, { lock: true });
      if (cart === undefined) throw new Error('Customer cart missing after insert');
      return { cart, token: undefined };
    }
    // A guest without a (valid) cart gets a new cart and a new token, even if it sent an
    // expired or unknown one. Each is a row kept for 30 days, so new ones are limited per IP.
    if (clientIp !== undefined) {
      await this.rateLimiter.consume(RATE_LIMITS.guestCartsPerIp, clientKey(clientIp));
    }
    const token = newCartToken();
    const [row] = await tx
      .insert(carts)
      .values({
        guestTokenHash: hashCartToken(token),
        expiresAt: guestCartExpiry(),
      })
      .returning({ id: carts.id });
    if (row === undefined) throw new Error('Cart insert returned no row');
    return { cart: { id: row.id, guest: true }, token };
  }

  private async findOrCreate(
    owner: CartOwner,
    tx: Transaction,
    clientIp?: string,
  ): Promise<{ cart: CartRef; token: string | undefined }> {
    const existing = await this.find(owner, tx, { lock: true });
    return existing === undefined
      ? this.create(owner, tx, clientIp)
      : { cart: existing, token: undefined };
  }

  private async requireLine(owner: CartOwner, variantId: string, kind: LineKind, tx: Transaction) {
    const cart = await this.find(owner, tx, { lock: true });
    const notInCart = notFound('That item is not in the cart.');
    if (cart === undefined) throw notInCart;
    const [line] = await tx
      .select({ quantity: cartItems.quantity })
      .from(cartItems)
      .where(lineOf(cart.id, variantId, kind));
    if (line === undefined) throw notInCart;
    return { cart, quantity: line.quantity };
  }

  private async lineCount(cartId: string, kind: LineKind, tx: Transaction): Promise<number> {
    const [row] = await tx
      .select({ lines: count() })
      .from(cartItems)
      .where(and(eq(cartItems.cartId, cartId), eq(cartItems.kind, kind)));
    return row?.lines ?? 0;
  }

  /** Lines of pieces over the piece limit, as only a merge can leave them, come back to 99. */
  private async capPieceLines(cartId: string, tx: Transaction): Promise<void> {
    const over = await tx
      .select({ variantId: cartItems.variantId })
      .from(cartItems)
      .where(and(eq(cartItems.cartId, cartId), gt(cartItems.quantity, MAX_CART_LINE_QUANTITY)));
    if (over.length === 0) return;
    const variants = await this.catalog.variantsForCart(
      over.map((line) => line.variantId),
      'uk',
      tx,
    );
    const pieces = over
      .map((line) => line.variantId)
      .filter((id) => variants.get(id)?.measure !== 'length');
    if (pieces.length === 0) return;
    await tx
      .update(cartItems)
      .set({ quantity: MAX_CART_LINE_QUANTITY })
      .where(
        and(
          eq(cartItems.cartId, cartId),
          eq(cartItems.kind, 'product'),
          inArray(cartItems.variantId, pieces),
        ),
      );
  }

  /** 409 when fewer than `quantity` are available now. Never says how many are (#80). */
  private async requireStock(variantId: string, quantity: number, tx: Transaction): Promise<void> {
    const stock = await this.inventory.stockFor([variantId], tx);
    const available = stock.get(variantId)?.available ?? 0;
    if (quantity > available) {
      throw new ProblemException(HttpStatus.CONFLICT, {
        code: 'insufficient_stock',
        detail: 'Not enough in stock for that quantity.',
      });
    }
  }

  /** Marks the cart changed; a guest cart's 30 days start again. */
  private async touch(cart: CartRef, tx: Transaction): Promise<void> {
    await tx
      .update(carts)
      .set(
        cart.guest
          ? { expiresAt: guestCartExpiry(), updatedAt: sql`now()` }
          : { updatedAt: sql`now()` },
      )
      .where(eq(carts.id, cart.id));
  }

  /** The cart with the catalog's current prices and today's stock. */
  private async view(cartId: string, locale: Locale): Promise<Cart> {
    const items = await this.db
      .select({
        variantId: cartItems.variantId,
        kind: cartItems.kind,
        quantity: cartItems.quantity,
      })
      .from(cartItems)
      .where(eq(cartItems.cartId, cartId))
      .orderBy(asc(cartItems.createdAt), asc(cartItems.id));
    const ids = items.map((item) => item.variantId);
    const [variants, stock] = await Promise.all([
      this.catalog.variantsForCart(ids, locale),
      this.inventory.stockFor(ids),
    ]);

    const lines: CartLine[] = [];
    for (const item of items) {
      const variant = variants.get(item.variantId);
      // A cart line's variant always exists: variants are never hard-deleted (FK RESTRICT).
      if (variant === undefined) continue;
      lines.push(
        toCartLine(variant, item.kind, item.quantity, stock.get(item.variantId)?.available ?? 0),
      );
    }
    const subtotal = lines
      .filter((line) => line.status === 'ok')
      .reduce((sum, line) => sum + line.lineTotal.amount, 0);
    return { lines, subtotal: { amount: subtotal, currency: CURRENCY } };
  }
}

/** The line as customers see it, at today's price and against what is `available` now. */
function toCartLine(
  variant: CatalogVariant,
  kind: LineKind,
  quantity: number,
  available: number,
): CartLine {
  const common = {
    kind,
    variantId: variant.variantId,
    productId: variant.productId,
    productSlug: variant.productSlug,
    name: variant.name,
    sku: variant.sku,
    attributes: variant.attributes,
    image: variant.image,
    quantity,
  };
  if (kind === 'sample') {
    // One piece at the sample price (ADR 0034). Without a price any more it cannot be ordered,
    // and shows as zero.
    const price = variant.samplePrice ?? { amount: 0, currency: CURRENCY };
    let status: CartLineStatus = 'ok';
    if (!variant.buyable || variant.samplePrice === null) status = 'unavailable';
    else if (available < variant.minQuantity) status = 'insufficient_stock';
    return {
      ...common,
      measure: 'piece',
      minQuantity: 1,
      quantityStep: 1,
      unitPrice: price,
      pricePerMetre: null,
      lineTotal: lineTotal(price, quantity),
      status,
    };
  }
  let status: CartLineStatus = 'ok';
  if (!variant.buyable) status = 'unavailable';
  else if (!quantityFits(variant, quantity)) status = 'invalid_quantity';
  else if (quantity > available) status = 'insufficient_stock';
  return {
    ...common,
    measure: variant.measure,
    minQuantity: variant.minQuantity,
    quantityStep: variant.quantityStep,
    unitPrice: variant.price,
    pricePerMetre:
      variant.measure === 'length'
        ? { amount: pricePerMetre(variant.price.amount), currency: variant.price.currency }
        : null,
    lineTotal: lineTotal(variant.price, quantity),
    status,
  };
}

function emptyCart(): Cart {
  return { lines: [], subtotal: { amount: 0, currency: CURRENCY } };
}
