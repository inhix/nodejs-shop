import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { EMAIL_MISMATCH } from '@shop/contracts';
import type { User } from '@shop/contracts';
import { eq, sql } from 'drizzle-orm';

import { BackInStockService } from '../catalog/back-in-stock.service.js';
import { CartService } from '../cart/cart.service.js';
import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { ReviewErasure } from '../feedback/review-erasure.service.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { ValidationProblemException } from '../http/validation.js';
import { OrdersService } from '../orders/orders.service.js';
import { RefundsService } from '../payments/refunds.service.js';
import { AuditService } from '../platform/audit/audit.service.js';
import { unusablePasswordHash } from './password.js';
import { SESSION_STORE } from './session.store.js';
import type { SessionStore } from './session.store.js';
import { lockBoth, mayManage } from './user-locks.js';
import { secondFactors, users } from './users.schema.js';

/** Shown as "Видалений покупець" wherever the admin names an account. */
const DELETED_NAME = { lastName: 'Видалений', firstName: 'покупець' } as const;

/** Unique, as the column needs, and never an address: `.invalid` is reserved (RFC 2606). */
function deletedEmail(userId: string): string {
  return `${userId}@deleted.invalid`;
}

function emailMismatch(): ValidationProblemException {
  return new ValidationProblemException([
    {
      in: 'body',
      pointer: '/email',
      code: EMAIL_MISMATCH,
      detail: 'This is not the email of the account.',
    },
  ]);
}

type Refusal = 'forbidden' | 'not_a_customer' | 'orders_in_progress';

const REFUSALS: Readonly<Record<Refusal, readonly [HttpStatus, string]>> = {
  forbidden: [HttpStatus.FORBIDDEN, 'You do not have permission to do this.'],
  not_a_customer: [HttpStatus.CONFLICT, 'Make this user a customer first.'],
  orders_in_progress: [
    HttpStatus.CONFLICT,
    'This customer has an order that has not ended yet, or money to get back.',
  ],
};

/**
 * Deletes a customer's account at their request (#597). The row stays, naming nobody, because
 * orders refer to it; the orders keep their own contacts for as long as tax law requires.
 */
@Injectable()
export class AccountDeletionService {
  private readonly logger = new Logger(AccountDeletionService.name);

  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(SESSION_STORE) private readonly sessions: SessionStore,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(CartService) private readonly carts: CartService,
    @Inject(BackInStockService) private readonly backInStock: BackInStockService,
    @Inject(OrdersService) private readonly orders: OrdersService,
    @Inject(ReviewErasure) private readonly reviews: ReviewErasure,
    // From the global `PaymentsModule`.
    @Inject(RefundsService) private readonly refunds: RefundsService,
  ) {}

  /** `email`: the customer's, typed by the administrator, so the wrong page deletes nobody. */
  async delete(actor: User, userId: string, email: string, requestId: string): Promise<void> {
    // Hashing takes tens of milliseconds; do it before the transaction opens.
    const passwordHash = await unusablePasswordHash();
    await this.db.transaction(async (tx) => {
      // The cart before the person, as checkout locks them, so the two cannot deadlock. A refusal
      // below rolls this back.
      await this.carts.deleteOf(userId, tx);
      const locked = await lockBoth(actor.id, userId, tx);
      if (!mayManage(locked, actor.id)) throw this.refused('forbidden', actor.id, userId);
      const person = locked.find((row) => row.id === userId);
      if (person === undefined) {
        throw new ProblemException(HttpStatus.NOT_FOUND, { detail: 'No such user.' });
      }
      if (person.role !== 'customer') throw this.refused('not_a_customer', actor.id, userId);
      if (person.email !== email) throw emailMismatch();
      // An order being placed from the account holds the row locked above, so it is seen here.
      const owner = { userId, ...(person.emailVerified && { verifiedEmail: person.email }) };
      const orders = await this.orders.ordersOfAccount(owner, tx);
      const unfinished = orders.some(({ ended }) => !ended);
      const ids = orders.map(({ id }) => id);
      if (unfinished || (await this.refunds.owesExcess(ids, tx))) {
        throw this.refused('orders_in_progress', actor.id, userId);
      }
      await tx
        .update(users)
        .set({
          ...DELETED_NAME,
          email: deletedEmail(userId),
          paternalName: null,
          phone: null,
          passwordHash,
          emailVerifiedAt: null,
          emailVerificationTokenHash: null,
          emailVerificationExpiresAt: null,
          passwordResetTokenHash: null,
          passwordResetExpiresAt: null,
          deletedAt: sql`now()`,
        })
        .where(eq(users.id, userId));
      await this.backInStock.forgetAddress(person.email, tx);
      await this.reviews.forgetPerson(owner, tx);
      await tx.delete(secondFactors).where(eq(secondFactors.userId, userId));
      await this.sessions.revokeAllForUser(userId, tx);
      // No `changes`: the audit log is never deleted, so it must not keep what was removed.
      await this.audit.record(
        { action: 'user.deleted', entityType: 'user', entityId: userId },
        { actorId: actor.id, requestId },
        tx,
      );
    });
    this.logger.log({ actorId: actor.id, targetId: userId }, 'Account deleted');
  }

  private refused(refusal: Refusal, actorId: string, targetId: string): ProblemException {
    this.logger.warn(
      { actorId, targetId, action: 'delete_account', reason: refusal },
      'Admin action refused',
    );
    const [status, detail] = REFUSALS[refusal];
    return new ProblemException(status, { code: refusal, detail });
  }
}
