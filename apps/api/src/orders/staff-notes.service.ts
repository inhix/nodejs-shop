import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { isForeignKeyViolation } from '../database/errors.js';
import { ProblemException } from '../http/problem-details.filter.js';
import { AuditService } from '../platform/audit/audit.service.js';
import type { AuditContext } from '../platform/audit/audit.service.js';
import { orderStaffNotes } from './orders.schema.js';

export interface StaffNote {
  readonly id: string;
  /** `null` once its author deleted it. */
  readonly text: string | null;
  readonly authorId: string;
  readonly createdAt: string;
  readonly deletedAt: string | null;
}

type StaffContext = AuditContext & { readonly actorId: string };

/**
 * What staff write to each other about an order (#705, ADR 0050). Never part of anything a customer
 * gets. The audit log says who wrote or deleted a note, not what it said.
 */
@Injectable()
export class StaffNotesService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /** Newest first, deleted ones included. */
  async forOrder(orderId: string): Promise<StaffNote[]> {
    const rows = await this.db
      .select()
      .from(orderStaffNotes)
      .where(eq(orderStaffNotes.orderId, orderId))
      .orderBy(desc(orderStaffNotes.createdAt), desc(orderStaffNotes.id));
    return rows.map((row) => ({
      id: row.id,
      text: row.text,
      authorId: row.authorId,
      createdAt: row.createdAt.toISOString(),
      deletedAt: row.deletedAt?.toISOString() ?? null,
    }));
  }

  async add(orderId: string, text: string, context: StaffContext): Promise<void> {
    try {
      await this.db.transaction(async (tx) => {
        const [note] = await tx
          .insert(orderStaffNotes)
          .values({ orderId, text, authorId: context.actorId })
          .returning({ id: orderStaffNotes.id });
        if (note === undefined) throw new Error('Staff note insert returned no row');
        await this.audit.record(
          {
            action: 'order.staff_note_added',
            entityType: 'order',
            entityId: orderId,
            changes: { staffNote: { from: null, to: note.id } },
          },
          context,
          tx,
        );
      });
    } catch (error) {
      if (isForeignKeyViolation(error, 'order_staff_notes_order_id_orders_id_fk')) throw notFound();
      throw error;
    }
  }

  /** Clears the text for good; who wrote it and when stays. A repeat changes nothing. */
  async remove(orderId: string, noteId: string, context: StaffContext): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [note] = await tx
        .select({ authorId: orderStaffNotes.authorId, deletedAt: orderStaffNotes.deletedAt })
        .from(orderStaffNotes)
        .where(and(eq(orderStaffNotes.id, noteId), eq(orderStaffNotes.orderId, orderId)))
        .for('update');
      if (note === undefined) throw notFound();
      if (note.authorId !== context.actorId) {
        throw new ProblemException(HttpStatus.FORBIDDEN, {
          code: 'staff_note_not_yours',
          detail: 'Only the staff member who wrote a note can delete it.',
        });
      }
      if (note.deletedAt !== null) return;
      await tx
        .update(orderStaffNotes)
        .set({ text: null, deletedAt: new Date() })
        .where(eq(orderStaffNotes.id, noteId));
      await this.audit.record(
        {
          action: 'order.staff_note_deleted',
          entityType: 'order',
          entityId: orderId,
          changes: { staffNote: { from: noteId, to: null } },
        },
        context,
        tx,
      );
    });
  }
}

function notFound(): ProblemException {
  return new ProblemException(HttpStatus.NOT_FOUND);
}
