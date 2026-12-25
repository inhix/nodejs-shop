import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, or, sql } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, Transaction } from '../database/drizzle.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { discountCodes, discountRedemptions } from './checkout.schema.js';
import { discountAmount } from './discount.js';

/** Who is using a code: any earlier use matching one of these counts (#271, decision 2). */
export interface DiscountCustomer {
  readonly userId?: string | undefined;
  /** E.164. */
  readonly phone?: string | undefined;
  /** Lower-cased. */
  readonly email?: string | undefined;
}

/** A code that applies: the row and what it takes off. */
export interface AppliedDiscount {
  readonly codeId: string;
  readonly code: string;
  readonly amount: number;
}

/**
 * Discount codes at checkout (ADR 0026, #293). One evaluation decides whether a code applies,
 * for the preview and inside checkout; checkout locks the code row first, so the total limit and
 * "once per customer" hold under concurrent checkouts.
 */
@Injectable()
export class DiscountsService {
  private readonly logger = new Logger(DiscountsService.name);

  constructor(@Inject(DRIZZLE) private readonly db: Database) {}

  /**
   * What `code` takes off `subtotal`, or a 409 saying why it cannot be used. The same for every
   * customer: earlier uses are asked about separately, in `refuseUsed` (#423 M2).
   * `tx` with `lock`: checkout's transaction, which keeps the code row locked until it commits.
   */
  async evaluate(
    code: string,
    subtotal: number,
    options: { tx?: Transaction; lock?: boolean } = {},
  ): Promise<AppliedDiscount> {
    const db = options.tx ?? this.db;
    const query = db.select().from(discountCodes).where(eq(discountCodes.code, code));
    const [row] = options.lock === true ? await query.for('update') : await query;
    const now = Date.now();
    // A code that has not started answers like an unknown one: a guess must not reveal a
    // promotion before it begins (#423 M16).
    if (row?.active !== true || (row.startsAt !== null && row.startsAt.getTime() > now)) {
      throw refused(
        'discount_code_invalid',
        'This discount code does not exist or does not work now.',
      );
    }
    if (row.endsAt !== null && row.endsAt.getTime() <= now) {
      throw refused('discount_code_expired', 'This discount code has expired.');
    }
    if (subtotal < row.minOrderAmount) {
      throw refused('discount_code_minimum', 'The order is below this code’s minimum.', {
        minOrder: { amount: row.minOrderAmount, currency: 'UAH' },
      });
    }
    if (row.maxRedemptions !== null && row.redemptionCount >= row.maxRedemptions) {
      throw refused('discount_code_exhausted', 'This discount code has been used up.');
    }
    const amount = discountAmount(row, subtotal);
    if (amount <= 0) {
      throw refused('discount_code_not_applicable', 'This code takes nothing off this order.');
    }
    return { codeId: row.id, code: row.code, amount };
  }

  /**
   * "Once per customer": 409 if this customer already used the code. In checkout, pass the `tx`
   * that locked the code row in `evaluate`, so a use recorded meanwhile is seen. The answer says
   * something about whoever `customer` names, so only ask about the signed-in account, or when
   * the order would be placed otherwise (#423 M2).
   */
  async refuseUsed(
    applied: AppliedDiscount,
    customer: DiscountCustomer,
    tx?: Transaction,
  ): Promise<void> {
    if (await this.usedBy(applied.codeId, customer, tx ?? this.db)) {
      throw refused('discount_code_already_used', 'You have already used this discount code.');
    }
  }

  /** Records the use, in checkout's transaction, with the code row still locked. */
  async redeem(
    applied: AppliedDiscount,
    order: { readonly id: string; readonly userId: string | null },
    customer: { readonly phone: string; readonly email: string },
    tx: Transaction,
  ): Promise<void> {
    await tx.insert(discountRedemptions).values({
      discountCodeId: applied.codeId,
      orderId: order.id,
      userId: order.userId,
      customerPhone: customer.phone,
      customerEmail: customer.email,
      amount: applied.amount,
    });
    await tx
      .update(discountCodes)
      .set({ redemptionCount: sql`${discountCodes.redemptionCount} + 1` })
      .where(eq(discountCodes.id, applied.codeId));
  }

  /**
   * Gives the code back for an order cancelled before payment (#271, decision 3): the customer
   * may use it again, and it no longer counts toward the limit. Idempotent.
   */
  async release(orderId: string): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [redemption] = await tx
        .select()
        .from(discountRedemptions)
        .where(
          and(eq(discountRedemptions.orderId, orderId), eq(discountRedemptions.status, 'active')),
        );
      if (redemption === undefined) return false;
      // The code row first, as checkout locks it: the two never wait on each other in turn.
      await tx
        .select({ id: discountCodes.id })
        .from(discountCodes)
        .where(eq(discountCodes.id, redemption.discountCodeId))
        .for('update');
      const [released] = await tx
        .update(discountRedemptions)
        .set({ status: 'released' })
        .where(
          and(eq(discountRedemptions.id, redemption.id), eq(discountRedemptions.status, 'active')),
        )
        .returning({ id: discountRedemptions.id });
      if (released === undefined) return false;
      await tx
        .update(discountCodes)
        .set({ redemptionCount: sql`${discountCodes.redemptionCount} - 1` })
        .where(eq(discountCodes.id, redemption.discountCodeId));
      this.logger.log({ orderId, discountCodeId: redemption.discountCodeId }, 'Discount released');
      return true;
    });
  }

  /** The code an order used, for the staff view; null for none. */
  async codeForOrder(orderId: string): Promise<string | null> {
    const [row] = await this.db
      .select({ code: discountCodes.code })
      .from(discountRedemptions)
      .innerJoin(discountCodes, eq(discountRedemptions.discountCodeId, discountCodes.id))
      .where(eq(discountRedemptions.orderId, orderId));
    return row?.code ?? null;
  }

  private async usedBy(
    codeId: string,
    customer: DiscountCustomer,
    db: Database | Transaction,
  ): Promise<boolean> {
    const matches = [
      ...(customer.userId === undefined ? [] : [eq(discountRedemptions.userId, customer.userId)]),
      ...(customer.phone === undefined
        ? []
        : [eq(discountRedemptions.customerPhone, customer.phone)]),
      ...(customer.email === undefined
        ? []
        : [eq(discountRedemptions.customerEmail, customer.email)]),
    ];
    if (matches.length === 0) return false;
    const [used] = await db
      .select({ id: discountRedemptions.id })
      .from(discountRedemptions)
      .where(
        and(
          eq(discountRedemptions.discountCodeId, codeId),
          eq(discountRedemptions.status, 'active'),
          or(...matches),
        ),
      )
      .limit(1);
    return used !== undefined;
  }
}

/** 409: the stored state of the code (or this customer's use of it) holds it back. */
function refused(code: string, detail: string, extensions?: Record<string, unknown>) {
  return new ProblemException(HttpStatus.CONFLICT, {
    code,
    detail,
    ...(extensions !== undefined && { extensions }),
  });
}
