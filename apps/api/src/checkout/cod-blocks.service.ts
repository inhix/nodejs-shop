import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type {
  AdminCodBlock,
  AdminCodBlockList,
  AdminCodBlockListQuery,
  CreateCodBlockRequest,
} from '@shop/contracts';
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, or } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { z } from 'zod';

import { DRIZZLE } from '../database/database.module.js';
import type { Database, Transaction } from '../database/drizzle.js';
import { isForeignKeyViolation, isUniqueViolation } from '../database/errors.js';
import { decodeCursor, encodeCursor } from '../http/cursor.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { ValidationProblemException } from '../http/validation.js';
import { AuditService } from '../platform/audit/audit.service.js';
import type { AuditContext } from '../platform/audit/audit.service.js';
import { codBlocks } from './checkout.schema.js';
import { ukrainianPhone } from '../platform/phone.js';
import { AccountIdReader } from '../users/account-id.reader.js';

type CodBlockRow = typeof codBlocks.$inferSelect;

const cursorSchema = z.strictObject({ id: z.uuid() });

function toAdmin(row: CodBlockRow): AdminCodBlock {
  return {
    id: row.id,
    phone: row.phone,
    userId: row.userId,
    reason: row.reason,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    liftedAt: row.liftedAt?.toISOString() ?? null,
    liftedBy: row.liftedBy,
  };
}

/**
 * Whose cash on delivery is asked about: a phone (E.164), the order's email, and the account if
 * there is one.
 */
interface CodCustomer {
  readonly phone: string;
  readonly email: string;
  readonly userId?: string | null | undefined;
}

/**
 * The neutral refusal customers see (#299, decision 2): it never says they were blocked, nor does
 * its code, which their browser gets too (#423 M16).
 */
export function codUnavailable(): ProblemException {
  return new ProblemException(HttpStatus.CONFLICT, {
    code: 'cod_unavailable',
    detail: 'Cash on delivery isn’t available for this order. Please pay by card.',
  });
}

/**
 * Staff's "block cash on delivery" switch for a phone or an account (#299, #236 decision 13).
 * A block holds until lifted; lifting keeps the record. Orders already open are left to staff.
 */
@Injectable()
export class CodBlocksService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(AccountIdReader) private readonly accounts: AccountIdReader,
  ) {}

  /** Whether cash on delivery is blocked for this phone, this account or the email's account. */
  async isBlocked(who: CodCustomer, tx?: Transaction): Promise<boolean> {
    const [row] = await (tx ?? this.db)
      .select({ id: codBlocks.id })
      .from(codBlocks)
      .where(await this.activeFor(who, tx))
      .limit(1);
    return row !== undefined;
  }

  /** The active blocks behind `isBlocked`, oldest first (#429). */
  async activeBlocks(who: CodCustomer): Promise<AdminCodBlock[]> {
    const rows = await this.db
      .select()
      .from(codBlocks)
      .where(await this.activeFor(who))
      .orderBy(asc(codBlocks.id));
    return rows.map(toAdmin);
  }

  /**
   * An account's block also holds for its email, or signing out would avoid it (#423 M7). Confirmed
   * or not: otherwise leaving the email unconfirmed would avoid it too.
   */
  private async activeFor(who: CodCustomer, tx?: Transaction): Promise<SQL | undefined> {
    const accountIds = [who.userId, await this.accounts.idByEmail(who.email, tx)].filter(
      (id) => id != null,
    );
    return and(
      isNull(codBlocks.liftedAt),
      or(eq(codBlocks.phone, who.phone), inArray(codBlocks.userId, accountIds)),
    );
  }

  async list(query: AdminCodBlockListQuery): Promise<AdminCodBlockList> {
    const after =
      query.cursor === undefined ? undefined : decodeCursor(query.cursor, cursorSchema).id;
    const phone =
      query.phone === undefined ? undefined : (ukrainianPhone(query.phone) ?? query.phone);
    const rows = await this.db
      .select()
      .from(codBlocks)
      .where(
        and(
          phone === undefined ? undefined : eq(codBlocks.phone, phone),
          query.active === undefined
            ? undefined
            : query.active
              ? isNull(codBlocks.liftedAt)
              : isNotNull(codBlocks.liftedAt),
          after === undefined ? undefined : lt(codBlocks.id, after),
        ),
      )
      .orderBy(desc(codBlocks.id))
      .limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      items: page.map(toAdmin),
      nextCursor:
        rows.length > query.limit && last !== undefined ? encodeCursor({ id: last.id }) : null,
    };
  }

  async create(
    request: CreateCodBlockRequest,
    context: AuditContext & { actorId: string },
  ): Promise<AdminCodBlock> {
    let phone: string | null = null;
    if (request.phone !== undefined) {
      phone = ukrainianPhone(request.phone) ?? null;
      if (phone === null) {
        throw new ValidationProblemException([
          {
            in: 'body',
            pointer: '/phone',
            code: 'invalid_phone',
            detail: 'A Ukrainian mobile number, e.g. 050 123 45 67.',
          },
        ]);
      }
    }
    try {
      return await this.db.transaction(async (tx) => {
        const [row] = await tx
          .insert(codBlocks)
          .values({
            phone,
            userId: request.userId ?? null,
            reason: request.reason,
            createdBy: context.actorId,
          })
          .returning();
        if (row === undefined) throw new Error('COD block insert returned no row');
        await this.audit.record(
          {
            action: 'cod_block.created',
            entityType: 'cod_block',
            entityId: row.id,
            changes: {
              target: { from: null, to: row.phone === null ? 'account' : 'phone' },
              reason: { from: null, to: row.reason },
            },
          },
          context,
          tx,
        );
        return toAdmin(row);
      });
    } catch (error) {
      if (
        isUniqueViolation(error, 'cod_blocks_active_phone_key') ||
        isUniqueViolation(error, 'cod_blocks_active_user_key')
      ) {
        throw new ProblemException(HttpStatus.CONFLICT, {
          code: 'cod_block_exists',
          detail: 'Cash on delivery is already blocked for this phone or account.',
        });
      }
      if (isForeignKeyViolation(error, 'cod_blocks_user_id_users_id_fk')) {
        throw new ValidationProblemException([
          { in: 'body', pointer: '/userId', code: 'unknown_user', detail: 'No such user.' },
        ]);
      }
      throw error;
    }
  }

  /** Lifts a block, keeping the record; lifting a lifted block changes nothing. */
  async lift(id: string, context: AuditContext & { actorId: string }): Promise<AdminCodBlock> {
    return this.db.transaction(async (tx) => {
      const [current] = await tx.select().from(codBlocks).where(eq(codBlocks.id, id)).for('update');
      if (current === undefined) {
        throw new ProblemException(HttpStatus.NOT_FOUND, { detail: 'No such COD block.' });
      }
      if (current.liftedAt !== null) return toAdmin(current);
      const [lifted] = await tx
        .update(codBlocks)
        .set({ liftedAt: new Date(), liftedBy: context.actorId })
        .where(eq(codBlocks.id, id))
        .returning();
      if (lifted === undefined) throw new Error('COD block vanished');
      await this.audit.record(
        {
          action: 'cod_block.lifted',
          entityType: 'cod_block',
          entityId: id,
          changes: { liftedAt: { from: null, to: lifted.liftedAt?.toISOString() ?? null } },
        },
        context,
        tx,
      );
      return toAdmin(lifted);
    });
  }
}
