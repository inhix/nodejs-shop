import { Inject, Injectable } from '@nestjs/common';
import type {
  AdminDiscountCode,
  AdminDiscountCodeList,
  AdminDiscountCodeListQuery,
  CreateDiscountCodeRequest,
  DiscountValue,
  UpdateDiscountCodeRequest,
} from '@shop/contracts';
import { and, desc, eq, ilike, inArray, lt } from 'drizzle-orm';
import { z } from 'zod';

import { conflict, notFound, sameValue, staleVersion } from '../catalog/editing.js';
import { DRIZZLE } from '../database/database.module.js';
import type { Database, Transaction } from '../database/drizzle.js';
import { isUniqueViolation } from '../database/errors.js';
import { decodeCursor, encodeCursor } from '../http/cursor.js';
import { AuditService } from '../platform/audit/audit.service.js';
import type { AuditContext } from '../platform/audit/audit.service.js';
import { discountCodes, discountRedemptions } from './checkout.schema.js';

type DiscountCodeRow = typeof discountCodes.$inferSelect;

/** Codes are listed newest first; UUIDv7 IDs sort by creation, so the ID is the cursor. */
const cursorSchema = z.strictObject({ id: z.uuid() });

function valueOf(row: Pick<DiscountCodeRow, 'kind' | 'value'>): DiscountValue {
  return row.kind === 'percent'
    ? { kind: 'percent', percent: row.value }
    : { kind: 'fixed', amount: row.value };
}

function columnsOf(value: DiscountValue): Pick<DiscountCodeRow, 'kind' | 'value'> {
  return value.kind === 'percent'
    ? { kind: 'percent', value: value.percent }
    : { kind: 'fixed', value: value.amount };
}

/** What staff can set on a code, as the audit log records it. */
function settingsOf(row: DiscountCodeRow) {
  return {
    value: valueOf(row),
    minOrderAmount: row.minOrderAmount,
    startsAt: row.startsAt?.toISOString() ?? null,
    endsAt: row.endsAt?.toISOString() ?? null,
    maxRedemptions: row.maxRedemptions,
    active: row.active,
    note: row.note,
  };
}

function toAdmin(row: DiscountCodeRow, used: boolean): AdminDiscountCode {
  return {
    id: row.id,
    code: row.code,
    value: valueOf(row),
    minOrder: { amount: row.minOrderAmount, currency: 'UAH' },
    startsAt: row.startsAt?.toISOString() ?? null,
    endsAt: row.endsAt?.toISOString() ?? null,
    maxRedemptions: row.maxRedemptions,
    redemptionCount: row.redemptionCount,
    used,
    active: row.active,
    note: row.note,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** `%` and `_` in a search are literal characters, not wildcards. */
function escapeLike(text: string): string {
  return text.replaceAll(/[\\%_]/g, (character) => `\\${character}`);
}

/**
 * Staff management of discount codes (#271). Every change is audit-logged and based on the
 * version staff loaded (409 `stale_version`). A code's text never changes; its kind and value
 * change only before its first use; a used code is retired by deactivating it, never deleted.
 * Used means that any order ever took it, a cancelled one too (#423 M8).
 */
@Injectable()
export class AdminDiscountCodesService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async list(query: AdminDiscountCodeListQuery): Promise<AdminDiscountCodeList> {
    const after =
      query.cursor === undefined ? undefined : decodeCursor(query.cursor, cursorSchema).id;
    const rows = await this.db
      .select()
      .from(discountCodes)
      .where(
        and(
          query.q === undefined ? undefined : ilike(discountCodes.code, `%${escapeLike(query.q)}%`),
          query.active === undefined ? undefined : eq(discountCodes.active, query.active),
          after === undefined ? undefined : lt(discountCodes.id, after),
        ),
      )
      .orderBy(desc(discountCodes.id))
      // One extra row tells whether another page follows.
      .limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    const used = await usedCodes(this.db, page);
    return {
      items: page.map((row) => toAdmin(row, used.has(row.id))),
      nextCursor:
        rows.length > query.limit && last !== undefined ? encodeCursor({ id: last.id }) : null,
    };
  }

  async get(id: string): Promise<AdminDiscountCode> {
    const [row] = await this.db.select().from(discountCodes).where(eq(discountCodes.id, id));
    if (row === undefined) throw notFound('discount code');
    return toAdmin(row, await isUsed(this.db, row));
  }

  async create(
    request: CreateDiscountCodeRequest,
    context: AuditContext,
  ): Promise<AdminDiscountCode> {
    try {
      return await this.db.transaction(async (tx) => {
        const [row] = await tx
          .insert(discountCodes)
          .values({
            code: request.code,
            ...columnsOf(request.value),
            minOrderAmount: request.minOrderAmount,
            startsAt: request.startsAt === null ? null : new Date(request.startsAt),
            endsAt: request.endsAt === null ? null : new Date(request.endsAt),
            maxRedemptions: request.maxRedemptions,
            active: request.active,
            note: request.note,
          })
          .returning();
        if (row === undefined) throw new Error('Discount code insert returned no row');
        await this.audit.record(
          {
            action: 'discount_code.created',
            entityType: 'discount_code',
            entityId: row.id,
            // Every rule that was set (#423 M17); one left empty is no change.
            changes: Object.fromEntries(
              Object.entries({ code: row.code, ...settingsOf(row) })
                .filter(([, to]) => to !== null)
                .map(([key, to]) => [key, { from: null, to }]),
            ),
          },
          context,
          tx,
        );
        return toAdmin(row, false);
      });
    } catch (error) {
      if (isUniqueViolation(error, 'discount_codes_code_key')) {
        throw conflict('discount_code_taken', 'A discount code with this text already exists.');
      }
      throw error;
    }
  }

  async update(
    id: string,
    request: UpdateDiscountCodeRequest,
    context: AuditContext,
  ): Promise<AdminDiscountCode> {
    return this.db.transaction(async (tx) => {
      const current = await lock(tx, id);
      if (current.version !== request.version) {
        throw staleVersion('discount code', current.version);
      }
      const before = settingsOf(current);
      const next = {
        value: request.value ?? before.value,
        minOrderAmount: request.minOrderAmount ?? before.minOrderAmount,
        startsAt: request.startsAt === undefined ? before.startsAt : request.startsAt,
        endsAt: request.endsAt === undefined ? before.endsAt : request.endsAt,
        maxRedemptions:
          request.maxRedemptions === undefined ? before.maxRedemptions : request.maxRedemptions,
        active: request.active ?? before.active,
        note: request.note === undefined ? before.note : request.note,
      };
      const changes: Record<string, { from: unknown; to: unknown }> = {};
      for (const key of Object.keys(next) as (keyof typeof next)[]) {
        if (!sameValue(before[key], next[key])) changes[key] = { from: before[key], to: next[key] };
      }
      const used = await isUsed(tx, current);
      if (Object.keys(changes).length === 0) return toAdmin(current, used);
      if ('value' in changes && used) {
        throw conflict(
          'discount_code_used',
          'This code has been used: its value can no longer change. Deactivate it and create a new one.',
        );
      }
      // A window that ends before it starts, from a change to one side only.
      if (
        next.startsAt !== null &&
        next.endsAt !== null &&
        Date.parse(next.endsAt) <= Date.parse(next.startsAt)
      ) {
        throw conflict('invalid_discount_window', 'The code must end after it starts.');
      }
      const [updated] = await tx
        .update(discountCodes)
        .set({
          ...columnsOf(next.value),
          minOrderAmount: next.minOrderAmount,
          startsAt: next.startsAt === null ? null : new Date(next.startsAt),
          endsAt: next.endsAt === null ? null : new Date(next.endsAt),
          maxRedemptions: next.maxRedemptions,
          active: next.active,
          note: next.note,
          version: current.version + 1,
        })
        .where(eq(discountCodes.id, id))
        .returning();
      if (updated === undefined) throw notFound('discount code');
      await this.audit.record(
        { action: 'discount_code.updated', entityType: 'discount_code', entityId: id, changes },
        context,
        tx,
      );
      return toAdmin(updated, used);
    });
  }

  /** Only a code never used; a used one is deactivated instead (#271, decision 6). */
  async remove(id: string, version: number, context: AuditContext): Promise<void> {
    await this.db.transaction(async (tx) => {
      const current = await lock(tx, id);
      if (current.version !== version) throw staleVersion('discount code', current.version);
      if (await isUsed(tx, current)) {
        throw conflict(
          'discount_code_used',
          'This code has been used and cannot be deleted. Deactivate it instead.',
        );
      }
      await tx.delete(discountCodes).where(eq(discountCodes.id, id));
      await this.audit.record(
        {
          action: 'discount_code.deleted',
          entityType: 'discount_code',
          entityId: id,
          changes: { code: { from: current.code, to: null } },
        },
        context,
        tx,
      );
    });
  }
}

/**
 * Which of these codes any order ever took. `redemptionCount` alone does not say: it goes back
 * down when an order is cancelled before payment, while the redemption stays (#423 M8).
 */
async function usedCodes(
  db: Database | Transaction,
  codes: readonly DiscountCodeRow[],
): Promise<Set<string>> {
  const used = new Set(codes.filter((code) => code.redemptionCount > 0).map((code) => code.id));
  const unsure = codes.filter((code) => !used.has(code.id)).map((code) => code.id);
  if (unsure.length === 0) return used;
  const rows = await db
    .selectDistinct({ id: discountRedemptions.discountCodeId })
    .from(discountRedemptions)
    .where(inArray(discountRedemptions.discountCodeId, unsure));
  for (const { id } of rows) used.add(id);
  return used;
}

/** While the code's row is locked, no order can take it: checkout locks the same row. */
async function isUsed(db: Database | Transaction, code: DiscountCodeRow): Promise<boolean> {
  return (await usedCodes(db, [code])).has(code.id);
}

async function lock(tx: Transaction, id: string): Promise<DiscountCodeRow> {
  const [row] = await tx.select().from(discountCodes).where(eq(discountCodes.id, id)).for('update');
  if (row === undefined) throw notFound('discount code');
  return row;
}
