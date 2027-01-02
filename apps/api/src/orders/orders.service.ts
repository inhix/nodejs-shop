import { HttpStatus, Inject, Injectable, Optional } from '@nestjs/common';
import {
  PAYMENT_METHODS,
  pricePerMetre,
  TERMINAL_ORDER_STATUSES,
  isStorableTime,
} from '@shop/contracts';
import type {
  AdminOrder,
  AdminOrderList,
  DeliverySnapshot,
  LineKind,
  Locale,
  LocalizedText,
  Measure,
  Order,
  OrderList,
  OrderPaymentState,
  OrderListQuery,
  OrderStatus,
  PaymentMethod,
  User,
  VariantAttributes,
} from '@shop/contracts';
import { and, asc, count, desc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { z } from 'zod';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, DbExecutor, Transaction } from '../database/drizzle.js';
import { decodeCursor, encodeCursor } from '../http/cursor.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { lineName } from './line-name.js';
import { PENDING_PAYMENT_STATES } from './order-payment-state.js';
import type { PendingPaymentStates } from './order-payment-state.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import { hashSecretToken, newSecretToken } from '../platform/secret-token.js';
import { initialStatus, transition } from './order-state-machine.js';
import type {
  Actor,
  OrderEvent,
  OrderEventType,
  TransitionError,
  TransitionResult,
} from './order-state-machine.js';
import { ORDER_STATUS_EVENTS, orderPlaced } from './orders.events.js';
import type { OrderOutboxEvent } from './orders.events.js';
import {
  BOUGHT_STATUSES,
  OPEN_COD_STATUSES,
  ORDER_PLACED_EVENT,
  orderItems,
  orders,
  orderStatusHistory,
} from './orders.schema.js';
import { sampleCode } from './sample-line.js';

/** All prices are hryvnias (#112). */
const CURRENCY = 'UAH';

/** One line of a new order: the variant as it is being bought, priced by checkout. */
export interface NewOrderLine {
  readonly variantId: string;
  /** Both languages, so the order reads right whatever the customer's language later. */
  readonly productName: LocalizedText;
  readonly sku: string;
  readonly attributes: VariantAttributes;
  /** Kopiykas, the catalog's price at purchase, for one quantity. */
  readonly unitPriceAmount: number;
  /** Pieces, or 10 cm steps of fabric (ADR 0032). */
  readonly quantity: number;
  /** How the variant is counted; a piece when left out, as every line was before fabric. */
  readonly measure?: Measure;
  /** A sample (ADR 0034) is one piece; a line of the variant itself when left out. */
  readonly kind?: LineKind;
}

export interface NewOrder {
  /** The customer's account, or null for a guest. */
  readonly userId: string | null;
  readonly paymentMethod: PaymentMethod;
  readonly customer: {
    readonly email: string;
    readonly phone: string;
    readonly lastName: string;
    readonly firstName: string;
    readonly paternalName: string | null;
  };
  /**
   * Where the parcel goes (#245). Checkout always sends it; the database allows its absence only
   * for orders placed before it, which is why the type does too.
   */
  readonly delivery?: { readonly pickupPointId: string; readonly snapshot: DeliverySnapshot };
  /** What the customer asked for (#705). */
  readonly customerNote?: string;
  readonly locale: Locale;
  readonly lines: readonly NewOrderLine[];
  readonly discountAmount: number;
  readonly shippingAmount: number;
  /** Card orders only: when the unpaid order is cancelled and its stock released. */
  readonly paymentDueAt: Date | null;
  /** Checkout's scoped idempotency key (#167); see `findByCheckoutKey`. */
  readonly checkoutKey?: string;
  /** A hash of the checkout request, compared on a repeat (#182 H8). */
  readonly checkoutFingerprint?: string;
  /** Guest orders: SHA-256 of the cart token checked out from (#182 H4). */
  readonly guestCartTokenHash?: string;
  /**
   * Guest orders: the token to give the order, and that token sealed for a repeated checkout
   * (#182 H3). Without them a new token is made and nothing is sealed.
   */
  readonly accessToken?: { readonly token: string; readonly sealed: string };
}

export interface OrderForShipment {
  readonly id: string;
  readonly number: number;
  readonly status: OrderStatus;
  readonly paymentMethod: PaymentMethod;
  readonly totalAmount: number;
  readonly lastName: string;
  readonly firstName: string;
  readonly paternalName: string | null;
  readonly phone: string;
  /** Null for orders placed before pickup points (#245): no waybill for those. */
  readonly pickupPointId: string | null;
}

/** Staff's list filters (#247), normalized by the caller. */
export interface AdminOrderFilter {
  readonly statuses?: readonly OrderStatus[];
  readonly paymentMethod?: PaymentMethod;
  readonly placedFrom?: Date;
  readonly placedTo?: Date;
  readonly number?: number;
  /** E.164. */
  readonly phone?: string;
  /** Lower-cased. */
  readonly email?: string;
  /** Only these orders, e.g. those another module picked by waybill (#438). */
  readonly ids?: readonly string[];
  /** Placed from this account (#482). */
  readonly userId?: string;
  readonly limit: number;
  readonly cursor?: string;
}

/** A page of staff's list without the waybills, which checkout adds (#438). */
export interface AdminOrderPage {
  readonly items: Omit<AdminOrderList['items'][number], 'shipment'>[];
  readonly nextCursor: string | null;
}

/** `AdminOrder` without what other modules know, which checkout adds (#247, #249, #415). */
export type AdminOrderView = Omit<
  AdminOrder,
  | 'payments'
  | 'refunds'
  | 'receipts'
  | 'shipment'
  | 'allowedActions'
  | 'discountCode'
  | 'codBlocked'
  | 'codBlocks'
  | 'staffNotes'
  | 'timeline'
> & {
  /** Without staff's names: the users module knows them (#420). */
  readonly timeline: Omit<AdminOrder['timeline'][number], 'actorName'>[];
};

export interface OrderForEmail {
  readonly order: Order;
  readonly locale: Locale;
  readonly email: string;
  readonly firstName: string;
  /** `null`: a guest's order. */
  readonly userId: string | null;
  /** The guest's order token, sealed with the checkout key as context; null once cleared. */
  readonly sealedToken: { readonly sealed: string; readonly context: string } | null;
}

export interface ReceiptContents {
  readonly lines: readonly {
    readonly name: string;
    /** The item code: the SKU, or a sample's own code. */
    readonly sku: string;
    readonly unitPrice: number;
    readonly quantity: number;
    /** A fabric line goes to the fiscal provider in metres (ADR 0032). */
    readonly measure: Measure;
  }[];
  readonly discount: number;
  readonly shipping: number;
  readonly total: number;
  readonly email: string;
}

export interface PlacedOrder {
  readonly id: string;
  readonly number: number;
  readonly status: OrderStatus;
  readonly paymentMethod: PaymentMethod;
  readonly totalAmount: number;
  /** Guest orders only: it opens `/store/orders/{id}` (#165). */
  readonly accessToken?: string;
}

/** An order found by its checkout key, with what a repeat needs (#182 H3, H8). */
export interface CheckoutOrder extends PlacedOrder {
  readonly guest: boolean;
  readonly accessTokenSealed: string | null;
  readonly checkoutFingerprint: string | null;
}

/** What payments needs to know about an order it is asked to take money for (#169). */
export interface PayableOrder {
  readonly id: string;
  readonly number: number;
  readonly status: OrderStatus;
  readonly paymentMethod: PaymentMethod;
  /** Kopiykas. */
  readonly totalAmount: number;
  readonly paymentDueAt: Date | null;
  readonly locale: Locale;
  /** E.164; checkout's COD limit counts orders per phone (#174). */
  readonly customerPhone: string;
  /** Lower-cased; an account's cash-on-delivery block also matches its email (#423 M7). */
  readonly customerEmail: string;
}

/** Who acts on an order: its customer by session, or whoever holds a guest order's token. */
export interface OrderCaller {
  readonly userId?: string;
  /**
   * The signed-in customer's email, only while it is verified (#269): their guest orders with
   * that email count as theirs. Never set from an unverified address (3h decision 4).
   */
  readonly verifiedEmail?: string;
  readonly orderToken?: string;
}

/** An order whose parcel was handed over, for what its customer may say of the goods (ADR 0059). */
export interface ReceivedOrder {
  readonly id: string;
  /** Lower-cased. */
  readonly email: string;
  /** What was bought; samples left out. */
  readonly variantIds: readonly string[];
}

/** A signed-in customer, for their own order list and pages (#165, #269). */
export interface OrderOwner {
  readonly userId: string;
  /** Set only while the customer's email is verified. */
  readonly verifiedEmail?: string;
}

/** The signed-in customer, with their email only while it is verified (#269). */
export function ownerOf(user: User): OrderOwner {
  return { userId: user.id, ...(user.emailVerified && { verifiedEmail: user.email }) };
}

/**
 * The orders that are a customer's: placed while signed in, or placed as a guest with their
 * verified email (#269; nothing about the order changes, so its guest link keeps working).
 */
function ownedBy(owner: OrderOwner): SQL {
  const own = eq(orders.userId, owner.userId);
  return owner.verifiedEmail === undefined
    ? own
    : (or(own, and(isNull(orders.userId), eq(orders.customerEmail, owner.verifiedEmail))) ?? own);
}

/**
 * Which orders `caller` may act on; undefined when they bring no credentials at all. Either
 * proves the right: a guest who signed in meanwhile still holds the token.
 */
function callerAccess(caller: OrderCaller): SQL | undefined {
  const conditions = [
    ...(caller.userId === undefined
      ? []
      : [
          ownedBy({
            userId: caller.userId,
            ...(caller.verifiedEmail !== undefined && { verifiedEmail: caller.verifiedEmail }),
          }),
        ]),
    ...(caller.orderToken === undefined
      ? []
      : [eq(orders.accessTokenHash, hashSecretToken(caller.orderToken))]),
  ];
  return conditions.length === 0 ? undefined : or(...conditions);
}

/** The parcel was handed over, and nothing came back. */
const RECEIVED_STATUSES = ['delivered', 'completed'] as const satisfies readonly OrderStatus[];

/** Statuses in which the parcel has not left, so staff may still correct its delivery (#470 S5). */
const NOT_SENT_YET: ReadonlySet<OrderStatus> = new Set([
  'pending_payment',
  'confirmed',
  'paid',
  'fulfilling',
]);

export const deliveryChangeable = (status: OrderStatus): boolean => NOT_SENT_YET.has(status);

/** Who collects the parcel, and where when that changes (#470 S5). */
export interface NewDelivery {
  readonly lastName: string;
  readonly firstName: string;
  readonly paternalName: string | null;
  /** E.164. */
  readonly phone: string;
  readonly point?: { readonly id: string; readonly snapshot: DeliverySnapshot };
}

/** `applyEvent`'s outcome: the state machine's result, or no such order. */
export type ApplyEventResult =
  TransitionResult | { readonly ok: false; readonly error: { readonly kind: 'not_found' } };

export type ApplyEventError = TransitionError | { readonly kind: 'not_found' };

/** Orders are listed newest first; UUIDv7 IDs sort by creation, so the ID is the cursor. */
/** Orders completed per query by the completion job. */
const COMPLETION_BATCH = 200;

const cursorSchema = z.strictObject({ id: z.uuid() });

/**
 * The last order of a page of staff's list: placed at, then id (#247). In microseconds, as Postgres
 * keeps it: cut to milliseconds, it would skip orders placed in the same one (#470 S17).
 */
const adminCursorSchema = z.strictObject({
  placedAt: z.iso.datetime().refine(isStorableTime),
  id: z.uuid(),
});

const notFound = () =>
  new ProblemException(HttpStatus.NOT_FOUND, { code: 'not_found', detail: 'No such order.' });

function resolveText(text: LocalizedText, locale: Locale): string {
  return text[locale] ?? text.uk;
}

const money = (amount: number) => ({ amount, currency: CURRENCY });

/**
 * Orders (#165), owned by the orders module. Every status change goes through `applyEvent`,
 * the only writer of `orders.status`: it asks the state machine (ADR 0011), changes the status
 * compare-and-set, writes the history row and the outbox event, all in the caller's
 * transaction. Other modules use this service, never the tables (ADR 0001).
 */
@Injectable()
export class OrdersService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    // Provided by the payments module (#295); without it a pending order shows `not_started`.
    @Optional()
    @Inject(PENDING_PAYMENT_STATES)
    private readonly pendingPayments?: PendingPaymentStates,
  ) {}

  /**
   * `SELECT variant_id, customer …`: who bought which fabric in the last `days` days, for the
   * catalog to count inside its own query (ADR 0036), like inventory's `availableQuantities`.
   * `customer` is a phone number, which every order has, guests' too: count it, never select or
   * store it. Samples are not purchases of the fabric.
   */
  fabricBuyers(days: number): SQL {
    return sql`
      SELECT ${orderItems.variantId} AS variant_id, ${orders.customerPhone} AS customer
      FROM ${orderItems} JOIN ${orders} ON ${orders.id} = ${orderItems.orderId}
      WHERE ${orderItems.kind} = 'product' AND ${orderItems.measure} = 'length'
        AND ${or(
          ...PAYMENT_METHODS.map((method) =>
            and(eq(orders.paymentMethod, method), inArray(orders.status, BOUGHT_STATUSES[method])),
          ),
        )}
        AND ${orders.createdAt} > now() - make_interval(days => ${days}::int)
    `;
  }

  /**
   * Creates an order at its first status (ADR 0011), with its items as bought, its first
   * history row and `order.placed`, in the caller's transaction. Totals are computed here from
   * the lines; the caller reserves stock in the same transaction (InventoryService.reserve).
   */
  async placeOrder(order: NewOrder, tx: Transaction): Promise<PlacedOrder> {
    if (order.lines.length === 0) throw new Error('An order needs at least one line');
    const keys = order.lines.map((line) => `${line.kind ?? 'product'}:${line.variantId}`);
    if (new Set(keys).size !== order.lines.length) {
      throw new Error(
        'Each variant, and its sample, may appear once per order; add up quantities first',
      );
    }
    const subtotalAmount = order.lines.reduce(
      (sum, line) => sum + line.unitPriceAmount * line.quantity,
      0,
    );
    const totalAmount = subtotalAmount - order.discountAmount + order.shippingAmount;
    const status = initialStatus(order.paymentMethod);
    const accessToken =
      order.userId === null ? (order.accessToken?.token ?? newSecretToken()) : undefined;

    const [row] = await tx
      .insert(orders)
      .values({
        userId: order.userId,
        accessTokenHash: accessToken === undefined ? null : hashSecretToken(accessToken),
        accessTokenSealed: order.userId === null ? (order.accessToken?.sealed ?? null) : null,
        status,
        paymentMethod: order.paymentMethod,
        customerEmail: order.customer.email,
        customerPhone: order.customer.phone,
        customerLastName: order.customer.lastName,
        customerFirstName: order.customer.firstName,
        customerPaternalName: order.customer.paternalName,
        pickupPointId: order.delivery?.pickupPointId ?? null,
        deliverySnapshot: order.delivery?.snapshot ?? null,
        customerNote: order.customerNote ?? null,
        currency: CURRENCY,
        subtotalAmount,
        discountAmount: order.discountAmount,
        shippingAmount: order.shippingAmount,
        totalAmount,
        paymentDueAt: order.paymentDueAt,
        locale: order.locale,
        checkoutKey: order.checkoutKey ?? null,
        checkoutFingerprint: order.checkoutFingerprint ?? null,
        guestCartTokenHash: order.userId === null ? (order.guestCartTokenHash ?? null) : null,
      })
      .returning({ id: orders.id, number: orders.number });
    if (row === undefined) throw new Error('Order insert returned no row');

    await tx.insert(orderItems).values(
      order.lines.map((line) => ({
        orderId: row.id,
        variantId: line.variantId,
        productName: line.productName,
        sku: line.sku,
        variantAttributes: line.attributes,
        unitPriceAmount: line.unitPriceAmount,
        quantity: line.quantity,
        lineTotalAmount: line.unitPriceAmount * line.quantity,
        measure: line.measure ?? 'piece',
        kind: line.kind ?? 'product',
      })),
    );
    await tx.insert(orderStatusHistory).values({
      orderId: row.id,
      fromStatus: null,
      toStatus: status,
      event: ORDER_PLACED_EVENT,
      actorType: 'customer',
      actorId: order.userId,
    });
    await this.writeEvent(orderPlaced, row.id, status, null, order.paymentMethod, tx);

    return {
      id: row.id,
      number: row.number,
      status,
      paymentMethod: order.paymentMethod,
      totalAmount,
      ...(accessToken === undefined ? {} : { accessToken }),
    };
  }

  /**
   * Applies `event` to the order: the one way its status changes. Locks the order, asks the
   * state machine, and on success updates the status compare-and-set, writes the history row
   * and the event `order.<new status>`. A refusal (a duplicate webhook, a stale admin page) is
   * returned, not thrown; callers decide what it means (409 at the HTTP edge, ADR 0011).
   *
   * `actorId`: the user who acted, or null for the system.
   */
  async applyEvent(
    orderId: string,
    event: OrderEvent,
    actorId: string | null,
    tx: Transaction,
    options: { readonly note?: string } = {},
  ): Promise<ApplyEventResult> {
    const [order] = await tx
      .select({
        status: orders.status,
        paymentMethod: orders.paymentMethod,
        totalAmount: orders.totalAmount,
        currency: orders.currency,
      })
      .from(orders)
      .where(eq(orders.id, orderId))
      .for('update');
    if (order === undefined) return { ok: false, error: { kind: 'not_found' } };

    const result = transition(order, event);
    if (!result.ok) return result;

    // `switched_to_cod` also makes it a COD order with no payment deadline (#113, D3).
    const paymentMethod = event.type === 'switched_to_cod' ? 'cod' : order.paymentMethod;
    const updated = await tx
      .update(orders)
      .set({
        status: result.to,
        // A deadline belongs to an order waiting for its card payment only: paid, cancelled or
        // switched to COD, it has none (#185 J10, docs/architecture.md).
        ...(result.to !== 'pending_payment' && { paymentDueAt: null }),
        ...(event.type === 'switched_to_cod' && { paymentMethod: 'cod' }),
      })
      // Compare-and-set: the row is locked, so this is belt and braces against a future caller
      // that reads without the lock.
      .where(and(eq(orders.id, orderId), eq(orders.status, result.from)))
      .returning({ id: orders.id });
    if (updated.length === 0) throw new Error(`Order ${orderId} changed under its lock`);

    await tx.insert(orderStatusHistory).values({
      orderId,
      fromStatus: result.from,
      toStatus: result.to,
      event: event.type,
      actorType: event.actor,
      actorId,
      note: options.note ?? null,
    });
    if (result.to !== 'pending_payment') {
      await this.writeEvent(
        ORDER_STATUS_EVENTS[result.to],
        orderId,
        result.to,
        result.from,
        paymentMethod,
        tx,
      );
    }
    return result;
  }

  /**
   * The order as payments needs it (#169), if the caller may pay it: its customer (by session)
   * or, for a guest order, whoever holds its token. Undefined otherwise, as for no order: the
   * caller answers 404 either way.
   */
  async orderForPayment(orderId: string, caller: OrderCaller): Promise<PayableOrder | undefined> {
    const [row] = await this.db
      .select({
        id: orders.id,
        number: orders.number,
        status: orders.status,
        paymentMethod: orders.paymentMethod,
        totalAmount: orders.totalAmount,
        paymentDueAt: orders.paymentDueAt,
        locale: orders.locale,
        customerPhone: orders.customerPhone,
        customerEmail: orders.customerEmail,
      })
      .from(orders)
      .where(and(eq(orders.id, orderId), callerAccess(caller) ?? sql`false`));
    return row;
  }

  /**
   * The order's status as `tx` sees it now, for payments to check again under its per-order lock
   * (#181, G6): a cancel or a switch to COD may have committed since `orderForPayment` read it.
   */
  async currentStatus(orderId: string, tx: Transaction): Promise<OrderStatus | undefined> {
    const [row] = await tx
      .select({ status: orders.status })
      .from(orders)
      .where(eq(orders.id, orderId));
    return row?.status;
  }

  /**
   * The order as its customer sees it, for whoever may act on it (#174): the same access as
   * `orderForPayment`. 404 for anyone else, as for an order that does not exist.
   */
  async getForCaller(orderId: string, caller: OrderCaller, locale: Locale): Promise<Order> {
    const access = callerAccess(caller);
    const order =
      access === undefined
        ? undefined
        : await this.view(and(eq(orders.id, orderId), access), locale);
    if (order === undefined) throw notFound();
    return order;
  }

  /**
   * The order a checkout key placed, if any (#167), with what a repeat needs. `executor`: a
   * transaction holding checkout's lock on the key, so a repeat sees an order just committed.
   */
  async findByCheckoutKey(
    checkoutKey: string,
    executor: DbExecutor = this.db,
  ): Promise<CheckoutOrder | undefined> {
    const [row] = await executor
      .select({
        id: orders.id,
        number: orders.number,
        status: orders.status,
        paymentMethod: orders.paymentMethod,
        totalAmount: orders.totalAmount,
        userId: orders.userId,
        accessTokenSealed: orders.accessTokenSealed,
        checkoutFingerprint: orders.checkoutFingerprint,
      })
      .from(orders)
      .where(eq(orders.checkoutKey, checkoutKey));
    if (row === undefined) return undefined;
    const { userId, ...order } = row;
    return { ...order, guest: userId === null };
  }

  /**
   * Card orders still waiting for payment, for one customer or one guest cart (#182 H4).
   * `tx`: checkout's transaction, which holds the caller's cart lock, so two checkouts of one
   * caller count one after the other.
   */
  async countUnpaidCardOrders(
    caller: { readonly userId: string } | { readonly guestCartTokenHash: string },
    tx: Transaction,
  ): Promise<number> {
    const [row] = await tx
      .select({ unpaid: count() })
      .from(orders)
      .where(
        and(
          'userId' in caller
            ? eq(orders.userId, caller.userId)
            : eq(orders.guestCartTokenHash, caller.guestCartTokenHash),
          eq(orders.status, 'pending_payment'),
          eq(orders.paymentMethod, 'card'),
        ),
      );
    return row?.unpaid ?? 0;
  }

  /**
   * Clears the sealed copy of guest order tokens placed before `placedBefore` (#198 L12): a
   * repeated checkout comes within seconds, so a day later the copy is only a risk. At most
   * `limit` orders per call; returns how many were cleared.
   */
  async clearSealedTokens(placedBefore: Date, limit: number): Promise<number> {
    const cleared = await this.db.execute<{ id: string }>(sql`
      UPDATE orders SET access_token_sealed = NULL
      WHERE id IN (
        SELECT id FROM orders
        WHERE access_token_sealed IS NOT NULL AND created_at < ${placedBefore}
        ORDER BY created_at
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id
    `);
    return cleared.rows.length;
  }

  /**
   * Card orders still waiting for payment after their deadline, earliest deadline first (#173),
   * for the expiry job. Pages by `(payment_due_at, id)` after `after`, so orders the job leaves
   * waiting (a payment in progress) do not come back in the same run.
   */
  async unpaidPastDue(
    now: Date,
    limit: number,
    after?: { readonly dueAt: Date; readonly id: string },
  ): Promise<{ readonly id: string; readonly dueAt: Date }[]> {
    const rows = await this.db
      .select({ id: orders.id, dueAt: orders.paymentDueAt })
      .from(orders)
      .where(
        and(
          eq(orders.status, 'pending_payment'),
          lt(orders.paymentDueAt, now),
          after === undefined
            ? undefined
            : sql`(${orders.paymentDueAt}, ${orders.id}) > (${after.dueAt}, ${after.id})`,
        ),
      )
      .orderBy(asc(orders.paymentDueAt), asc(orders.id))
      .limit(limit);
    // `pending_payment` always has a deadline (orders_payment_due_while_pending).
    return rows.flatMap((row) => (row.dueAt === null ? [] : [{ id: row.id, dueAt: row.dueAt }]));
  }

  /**
   * How many cash-on-delivery orders this phone has on their way (#167). Takes a transaction
   * lock on the phone first, so two checkouts for one phone count one after the other and the
   * limit holds; the lock ends with the caller's transaction.
   */
  async lockAndCountOpenCodOrders(phone: string, tx: Transaction): Promise<number> {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`cod:${phone}`}, 0))`);
    const [row] = await tx
      .select({ open: count() })
      .from(orders)
      .where(
        and(
          eq(orders.customerPhone, phone),
          eq(orders.paymentMethod, 'cod'),
          inArray(orders.status, [...OPEN_COD_STATUSES]),
        ),
      );
    return row?.open ?? 0;
  }

  /**
   * Which of these orders have ended (`TERMINAL_ORDER_STATUSES`). For inventory's nightly check: an
   * ended order must hold no active reservation (#198 L18).
   */
  async endedOrderIds(orderIds: readonly string[]): Promise<string[]> {
    if (orderIds.length === 0) return [];
    const rows = await this.db
      .select({ id: orders.id })
      .from(orders)
      .where(
        and(
          inArray(orders.id, [...orderIds]),
          inArray(orders.status, [...TERMINAL_ORDER_STATUSES]),
        ),
      )
      .orderBy(orders.id);
    return rows.map((row) => row.id);
  }

  /**
   * This account's orders, guest orders with its verified email included (#613), and which have
   * ended (`TERMINAL_ORDER_STATUSES`, #597).
   */
  async ordersOfAccount(
    owner: OrderOwner,
    tx: Transaction,
  ): Promise<{ id: string; ended: boolean }[]> {
    const rows = await tx
      .select({ id: orders.id, status: orders.status })
      .from(orders)
      .where(ownedBy(owner));
    const terminal: readonly OrderStatus[] = TERMINAL_ORDER_STATUSES;
    return rows.map(({ id, status }) => ({ id, ended: terminal.includes(status) }));
  }

  /** Whether the order holds nothing but samples: it is paid by card only (ADR 0034). */
  async hasOnlySamples(orderId: string): Promise<boolean> {
    const kinds = await this.db
      .selectDistinct({ kind: orderItems.kind })
      .from(orderItems)
      .where(eq(orderItems.orderId, orderId));
    return kinds.length > 0 && kinds.every((row) => row.kind === 'sample');
  }

  /** Whether the order goes to a parcel locker: it is paid by card only (ADR 0020). */
  async goesToLocker(orderId: string, tx: Transaction): Promise<boolean> {
    const [order] = await tx
      .select({ delivery: orders.deliverySnapshot })
      .from(orders)
      .where(eq(orders.id, orderId));
    return order?.delivery?.kind === 'locker';
  }

  /**
   * What a fiscal receipt needs from an order (ADR 0021, #259): the snapshotted lines (Ukrainian
   * name, item code, unit price, quantity), the discount, the shipping charge and the customer's email.
   * Undefined when there is no such order.
   */
  async receiptContents(orderId: string): Promise<ReceiptContents | undefined> {
    const [order] = await this.db
      .select({
        discountAmount: orders.discountAmount,
        shippingAmount: orders.shippingAmount,
        totalAmount: orders.totalAmount,
        customerEmail: orders.customerEmail,
      })
      .from(orders)
      .where(eq(orders.id, orderId));
    if (order === undefined) return undefined;
    const lines = await this.db
      .select({
        productName: orderItems.productName,
        sku: orderItems.sku,
        attributes: orderItems.variantAttributes,
        kind: orderItems.kind,
        unitPriceAmount: orderItems.unitPriceAmount,
        quantity: orderItems.quantity,
        measure: orderItems.measure,
      })
      .from(orderItems)
      .where(eq(orderItems.orderId, orderId))
      .orderBy(asc(orderItems.id));
    return {
      lines: lines.map((line) => ({
        name: lineName({ ...line, name: line.productName.uk }, 'uk'),
        sku: line.kind === 'sample' ? sampleCode(line.sku) : line.sku,
        unitPrice: line.unitPriceAmount,
        quantity: line.quantity,
        measure: line.measure,
      })),
      discount: order.discountAmount,
      shipping: order.shippingAmount,
      total: order.totalAmount,
      email: order.customerEmail,
    };
  }

  /**
   * What an order email needs (ADR 0023, #263): the order as the customer sees it, in the order's
   * language, the address and first name to write to, and for a guest the sealed token for the
   * order link (cleared a day after checkout, so possibly gone). Undefined if there is no order.
   */
  async orderForEmail(orderId: string): Promise<OrderForEmail | undefined> {
    const [row] = await this.db
      .select({
        locale: orders.locale,
        email: orders.customerEmail,
        firstName: orders.customerFirstName,
        userId: orders.userId,
        accessTokenSealed: orders.accessTokenSealed,
        checkoutKey: orders.checkoutKey,
      })
      .from(orders)
      .where(eq(orders.id, orderId));
    if (row === undefined) return undefined;
    const order = await this.view(eq(orders.id, orderId), row.locale);
    if (order === undefined) return undefined;
    return {
      order,
      locale: row.locale,
      email: row.email,
      firstName: row.firstName,
      userId: row.userId,
      sealedToken:
        row.accessTokenSealed === null || row.checkoutKey === null
          ? null
          : { sealed: row.accessTokenSealed, context: row.checkoutKey },
    };
  }

  /** Whether the order's history has this event, from this actor if one is given (#257). */
  async hadEvent(
    orderId: string,
    event: { readonly type: OrderEventType; readonly actor?: Actor },
    executor: DbExecutor = this.db,
  ): Promise<boolean> {
    const [row] = await executor
      .select({ id: orderStatusHistory.id })
      .from(orderStatusHistory)
      .where(
        and(
          eq(orderStatusHistory.orderId, orderId),
          eq(orderStatusHistory.event, event.type),
          event.actor === undefined ? undefined : eq(orderStatusHistory.actorType, event.actor),
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  /** IDs of orders in a status, oldest change first, at most `limit` (catch-up jobs, #255). */
  /** Order numbers by ID, for staff alerts (#297); unknown IDs are left out. */
  async numbersFor(orderIds: readonly string[]): Promise<Map<string, number>> {
    if (orderIds.length === 0) return new Map();
    const rows = await this.db
      .select({ id: orders.id, number: orders.number })
      .from(orders)
      .where(inArray(orders.id, [...orderIds]));
    return new Map(rows.map((row) => [row.id, row.number]));
  }

  async idsInStatus(status: OrderStatus, limit: number): Promise<string[]> {
    const rows = await this.db
      .select({ id: orders.id })
      .from(orders)
      .where(eq(orders.status, status))
      .orderBy(asc(orders.statusChangedAt), asc(orders.id))
      .limit(limit);
    return rows.map((row) => row.id);
  }

  /** Where the customer's newest order goes (#753); `null` without an order. */
  async lastPickupPointId(owner: OrderOwner): Promise<string | null> {
    const [last] = await this.db
      .select({ pickupPointId: orders.pickupPointId })
      .from(orders)
      .where(ownedBy(owner))
      .orderBy(desc(orders.id))
      .limit(1);
    return last?.pickupPointId ?? null;
  }

  /** The customer's orders, newest first. */
  async listForUser(owner: OrderOwner, query: OrderListQuery): Promise<OrderList> {
    const after =
      query.cursor === undefined ? undefined : decodeCursor(query.cursor, cursorSchema).id;
    const rows = await this.db
      .select({
        id: orders.id,
        number: orders.number,
        status: orders.status,
        paymentMethod: orders.paymentMethod,
        placedAt: orders.createdAt,
        totalAmount: orders.totalAmount,
        itemCount: sql<number>`(
          SELECT COALESCE(SUM(CASE oi.measure WHEN 'length' THEN 1 ELSE oi.quantity END), 0)::int
          FROM order_items oi WHERE oi.order_id = "orders"."id"
        )`,
      })
      .from(orders)
      .where(and(ownedBy(owner), after === undefined ? undefined : lt(orders.id, after)))
      .orderBy(desc(orders.id))
      // One extra row tells whether another page follows.
      .limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      items: page.map((row) => ({
        id: row.id,
        number: row.number,
        status: row.status,
        paymentMethod: row.paymentMethod,
        placedAt: row.placedAt.toISOString(),
        total: money(row.totalAmount),
        itemCount: row.itemCount,
      })),
      nextCursor:
        rows.length > query.limit && last !== undefined ? encodeCursor({ id: last.id }) : null,
    };
  }

  /**
   * `delivered` → `completed` for orders whose delivery day in Kyiv is more than `days` days before
   * the day of `at` (#253, #472 T19), in batches, each order in its own transaction. Returns how
   * many it completed.
   */
  async completeDelivered(at: Date, days: number): Promise<number> {
    // The start of the first delivery day that is still open, as the moment it was.
    const cutoff = sql`(date_trunc('day', ${at}::timestamptz AT TIME ZONE 'Europe/Kyiv') - make_interval(days => ${days}::int)) AT TIME ZONE 'Europe/Kyiv'`;
    let completed = 0;
    for (;;) {
      const due = await this.db
        .select({ id: orders.id })
        .from(orders)
        .where(and(eq(orders.status, 'delivered'), lt(orders.statusChangedAt, cutoff)))
        .orderBy(asc(orders.statusChangedAt), asc(orders.id))
        .limit(COMPLETION_BATCH);
      let batchCompleted = 0;
      for (const { id } of due) {
        const result = await this.db.transaction((tx) =>
          this.applyEvent(id, { type: 'return_period_ended', actor: 'system' }, null, tx),
        );
        // A return registered meanwhile moved it on: not this job's to complete.
        if (result.ok) batchCompleted += 1;
      }
      completed += batchCompleted;
      // A short batch is the last; a batch that completed nothing would come back the same.
      if (due.length < COMPLETION_BATCH || batchCompleted === 0) return completed;
    }
  }

  /**
   * What a waybill needs from an order (#249); undefined when there is no such order. With
   * `lockIn`, the order's row stays locked until that transaction ends, so its status holds (#470).
   */
  async orderForShipment(
    orderId: string,
    lockIn?: Transaction,
  ): Promise<OrderForShipment | undefined> {
    const query = (lockIn ?? this.db)
      .select({
        id: orders.id,
        number: orders.number,
        status: orders.status,
        paymentMethod: orders.paymentMethod,
        totalAmount: orders.totalAmount,
        lastName: orders.customerLastName,
        firstName: orders.customerFirstName,
        paternalName: orders.customerPaternalName,
        phone: orders.customerPhone,
        pickupPointId: orders.pickupPointId,
      })
      .from(orders)
      .where(eq(orders.id, orderId));
    const [row] = lockIn === undefined ? await query : await query.for('update');
    return row;
  }

  /** Staff's correction of an order the caller locked with `orderForShipment` and checked. */
  async changeDelivery(orderId: string, delivery: NewDelivery, tx: Transaction): Promise<void> {
    await tx
      .update(orders)
      .set({
        customerLastName: delivery.lastName,
        customerFirstName: delivery.firstName,
        customerPaternalName: delivery.paternalName,
        customerPhone: delivery.phone,
        ...(delivery.point !== undefined && {
          pickupPointId: delivery.point.id,
          deliverySnapshot: delivery.point.snapshot,
        }),
      })
      .where(eq(orders.id, orderId));
  }

  /**
   * The order once its parcel was handed over and nothing came back (ADR 0059); undefined before, and
   * with a `caller` whose order it is not.
   */
  async receivedOrder(orderId: string, caller?: OrderCaller): Promise<ReceivedOrder | undefined> {
    const access = caller === undefined ? sql`true` : callerAccess(caller);
    if (access === undefined) return undefined;
    const [order] = await this.db
      .select({ id: orders.id, email: orders.customerEmail })
      .from(orders)
      .where(and(eq(orders.id, orderId), inArray(orders.status, [...RECEIVED_STATUSES]), access));
    if (order === undefined) return undefined;
    const lines = await this.db
      .selectDistinct({ variantId: orderItems.variantId })
      .from(orderItems)
      .where(and(eq(orderItems.orderId, orderId), eq(orderItems.kind, 'product')));
    return { ...order, variantIds: lines.map(({ variantId }) => variantId) };
  }

  /** The customer's latest order like that with one of these variants, samples not counted. */
  async receivedOrderWith(
    owner: OrderOwner,
    variantIds: readonly string[],
  ): Promise<string | undefined> {
    if (variantIds.length === 0) return undefined;
    const [order] = await this.db
      .select({ id: orders.id })
      .from(orders)
      .innerJoin(orderItems, eq(orderItems.orderId, orders.id))
      .where(
        and(
          ownedBy(owner),
          inArray(orders.status, [...RECEIVED_STATUSES]),
          eq(orderItems.kind, 'product'),
          inArray(orderItems.variantId, [...variantIds]),
        ),
      )
      .orderBy(desc(orders.id))
      .limit(1);
    return order?.id;
  }

  /** How many orders are in this status (#493). */
  async countInStatus(status: OrderStatus): Promise<number> {
    return this.db.$count(orders, eq(orders.status, status));
  }

  /**
   * Every order in these statuses: for statuses few orders are in at a time, like `fulfilling`, or
   * among a few orders (`among`).
   */
  async allIdsInStatuses(
    statuses: readonly OrderStatus[],
    among?: readonly string[],
  ): Promise<string[]> {
    const rows = await this.db
      .select({ id: orders.id })
      .from(orders)
      .where(
        and(
          inArray(orders.status, [...statuses]),
          among === undefined ? undefined : inArray(orders.id, [...among]),
        ),
      );
    return rows.map((row) => row.id);
  }

  /**
   * Staff's order list (#247): newest first, keyset by (placed at, id). Filters arrive already
   * normalized by the caller (the phone as E.164, the email lower-cased).
   */
  async adminList(filter: AdminOrderFilter): Promise<AdminOrderPage> {
    const after =
      filter.cursor === undefined ? undefined : decodeCursor(filter.cursor, adminCursorSchema);
    const conditions: (SQL | undefined)[] = [
      filter.statuses === undefined ? undefined : inArray(orders.status, [...filter.statuses]),
      filter.ids === undefined ? undefined : inArray(orders.id, [...filter.ids]),
      filter.userId === undefined ? undefined : eq(orders.userId, filter.userId),
      filter.paymentMethod === undefined
        ? undefined
        : eq(orders.paymentMethod, filter.paymentMethod),
      filter.placedFrom === undefined
        ? undefined
        : sql`${orders.createdAt} >= ${filter.placedFrom}`,
      filter.placedTo === undefined ? undefined : lt(orders.createdAt, filter.placedTo),
      filter.number === undefined ? undefined : eq(orders.number, filter.number),
      filter.phone === undefined ? undefined : eq(orders.customerPhone, filter.phone),
      filter.email === undefined ? undefined : eq(orders.customerEmail, filter.email),
      after === undefined
        ? undefined
        : sql`(${orders.createdAt}, ${orders.id}) < (${after.placedAt}, ${after.id})`,
    ];
    const rows = await this.db
      .select({
        id: orders.id,
        number: orders.number,
        status: orders.status,
        paymentMethod: orders.paymentMethod,
        placedAt: orders.createdAt,
        placedAtMicros: sql<string>`to_char(${orders.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        totalAmount: orders.totalAmount,
        lastName: orders.customerLastName,
        firstName: orders.customerFirstName,
        phone: orders.customerPhone,
        hasCustomerNote: sql<boolean>`${orders.customerNote} IS NOT NULL`,
        hasStaffNote: sql<boolean>`EXISTS (
          SELECT 1 FROM order_staff_notes n WHERE n.order_id = "orders"."id" AND n.deleted_at IS NULL
        )`,
        city: sql<string | null>`${orders.deliverySnapshot} ->> 'city'`,
        itemCount: sql<number>`(
          SELECT COALESCE(SUM(CASE oi.measure WHEN 'length' THEN 1 ELSE oi.quantity END), 0)::int
          FROM order_items oi WHERE oi.order_id = "orders"."id"
        )`,
      })
      .from(orders)
      .where(and(...conditions))
      .orderBy(desc(orders.createdAt), desc(orders.id))
      .limit(filter.limit + 1);
    const page = rows.slice(0, filter.limit);
    const last = page.at(-1);
    return {
      items: page.map((row) => ({
        id: row.id,
        number: row.number,
        status: row.status,
        paymentMethod: row.paymentMethod,
        placedAt: row.placedAt.toISOString(),
        total: money(row.totalAmount),
        itemCount: row.itemCount,
        customer: { lastName: row.lastName, firstName: row.firstName, phone: row.phone },
        hasCustomerNote: row.hasCustomerNote,
        hasStaffNote: row.hasStaffNote,
        city: row.city,
      })),
      nextCursor:
        rows.length > filter.limit && last !== undefined
          ? encodeCursor({ placedAt: last.placedAtMicros, id: last.id })
          : null,
    };
  }

  /**
   * An order as staff see it (#247), without its payments (checkout adds them: orders does not
   * read payments). Undefined when there is no such order.
   */
  async adminView(orderId: string): Promise<AdminOrderView | undefined> {
    const base = await this.view(eq(orders.id, orderId), 'uk');
    if (base === undefined) return undefined;
    const [[customer], history] = await Promise.all([
      this.db
        .select({
          lastName: orders.customerLastName,
          firstName: orders.customerFirstName,
          paternalName: orders.customerPaternalName,
          email: orders.customerEmail,
          phone: orders.customerPhone,
          userId: orders.userId,
          locale: orders.locale,
        })
        .from(orders)
        .where(eq(orders.id, orderId)),
      this.db
        .select({
          status: orderStatusHistory.toStatus,
          at: orderStatusHistory.createdAt,
          event: orderStatusHistory.event,
          actorType: orderStatusHistory.actorType,
          actorId: orderStatusHistory.actorId,
          note: orderStatusHistory.note,
        })
        .from(orderStatusHistory)
        .where(eq(orderStatusHistory.orderId, orderId))
        .orderBy(asc(orderStatusHistory.createdAt), asc(orderStatusHistory.id)),
    ]);
    if (customer === undefined) return undefined;
    const { locale, ...contact } = customer;
    // The customer's timeline is replaced by staff's, with actors and notes.
    return {
      ...base,
      locale,
      customer: contact,
      timeline: history.map((step) => ({ ...step, at: step.at.toISOString() })),
    };
  }

  /** One of the customer's orders; 404 for anyone else's, as for one that does not exist. */
  async getForUser(owner: OrderOwner, orderId: string, locale: Locale): Promise<Order> {
    const order = await this.view(and(eq(orders.id, orderId), ownedBy(owner)), locale);
    if (order === undefined) throw notFound();
    return order;
  }

  /** A guest's order, opened by its token; 404 when the token does not open this order. */
  async getForGuest(orderId: string, token: string | undefined, locale: Locale): Promise<Order> {
    if (token === undefined) throw notFound();
    const order = await this.view(
      and(eq(orders.id, orderId), eq(orders.accessTokenHash, hashSecretToken(token))),
      locale,
    );
    if (order === undefined) throw notFound();
    return order;
  }

  private async view(where: ReturnType<typeof and>, locale: Locale): Promise<Order | undefined> {
    const [order] = await this.db.select().from(orders).where(where);
    if (order === undefined) return undefined;
    const [items, history] = await Promise.all([
      this.db
        .select()
        .from(orderItems)
        .where(eq(orderItems.orderId, order.id))
        .orderBy(asc(orderItems.createdAt), asc(orderItems.id)),
      this.db
        .select({ status: orderStatusHistory.toStatus, at: orderStatusHistory.createdAt })
        .from(orderStatusHistory)
        .where(eq(orderStatusHistory.orderId, order.id))
        .orderBy(asc(orderStatusHistory.createdAt), asc(orderStatusHistory.id)),
    ]);
    return {
      id: order.id,
      number: order.number,
      status: order.status,
      paymentMethod: order.paymentMethod,
      placedAt: order.createdAt.toISOString(),
      paymentDueAt: order.paymentDueAt?.toISOString() ?? null,
      items: items.map((item) => ({
        kind: item.kind,
        variantId: item.variantId,
        name: resolveText(item.productName, locale),
        sku: item.sku,
        attributes: item.variantAttributes,
        measure: item.measure,
        unitPrice: money(item.unitPriceAmount),
        pricePerMetre:
          item.measure === 'length' ? money(pricePerMetre(item.unitPriceAmount)) : null,
        quantity: item.quantity,
        lineTotal: money(item.lineTotalAmount),
      })),
      subtotal: money(order.subtotalAmount),
      discount: money(order.discountAmount),
      shipping: money(order.shippingAmount),
      total: money(order.totalAmount),
      delivery: order.deliverySnapshot,
      customerNote: order.customerNote,
      payment: { state: await this.paymentState(order, history) },
      timeline: history.map((step) => ({ status: step.status, at: step.at.toISOString() })),
    };
  }

  /**
   * Where the customer's payment stands (#295): paid once the order reached `paid` (card) or
   * `delivered` (cash on delivery); otherwise, for a card order waiting for payment, its latest
   * attempt, and for a cancelled one its refund if money was taken (#430 P8); never a provider's
   * own codes.
   */
  private async paymentState(
    order: { id: string; status: OrderStatus; paymentMethod: PaymentMethod },
    history: readonly { status: OrderStatus }[],
  ): Promise<OrderPaymentState> {
    const reached = (status: OrderStatus) => history.some((step) => step.status === status);
    if (order.status === 'cancelled') {
      const returned = (await this.pendingPayments?.returnedMoney(order.id)) ?? null;
      if (returned !== null) return returned;
    }
    if (order.paymentMethod === 'cod') return reached('delivered') ? 'paid' : 'cash_on_delivery';
    if (reached('paid')) return 'paid';
    if (order.status !== 'pending_payment') return 'not_started';
    return (await this.pendingPayments?.stateOf(order.id)) ?? 'not_started';
  }

  private async writeEvent(
    event: OrderOutboxEvent,
    orderId: string,
    status: OrderStatus,
    previousStatus: OrderStatus | null,
    paymentMethod: PaymentMethod,
    tx: Transaction,
  ): Promise<void> {
    await this.outbox.write(
      event,
      {
        aggregateType: 'order',
        aggregateId: orderId,
        payload: { orderId, status, previousStatus, paymentMethod },
      },
      tx,
    );
  }
}
