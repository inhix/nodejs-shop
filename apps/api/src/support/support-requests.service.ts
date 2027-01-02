import { Inject, Injectable } from '@nestjs/common';
import { SUPPORT_EXCERPT_LENGTH } from '@shop/contracts';
import type {
  ChangeSupportRequest,
  SupportRequest,
  SupportRequestCount,
  SupportRequestList,
  SupportRequestListQuery,
} from '@shop/contracts';
import { and, asc, desc, eq, gt, lt, ne, sql } from 'drizzle-orm';
import { z } from 'zod';

import { notFound, staleVersion } from '../catalog/editing.js';
import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { decodeCursor, encodeCursor } from '../http/cursor.js';
import { AuditService } from '../platform/audit/audit.service.js';
import type { AuditContext } from '../platform/audit/audit.service.js';
import { StaffNamesReader } from '../users/staff-names.reader.js';
import { supportMessages, supportRequests } from './support.schema.js';

const cursorSchema = z.strictObject({ id: z.uuid() });

type StaffContext = AuditContext & { readonly actorId: string };

/**
 * What customers sent, as staff work through it (#820, ADR 0057). The audit log says who took or
 * finished a request, never what was in it.
 */
@Injectable()
export class SupportRequestsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(StaffNamesReader) private readonly staffNames: StaffNamesReader,
  ) {}

  /** By ID, which starts with the time it came in. */
  async list({ state, limit, cursor }: SupportRequestListQuery): Promise<SupportRequestList> {
    const after = cursor === undefined ? undefined : decodeCursor(cursor, cursorSchema).id;
    const open = state === 'open';
    const rows = await this.db
      .select({
        request: supportRequests,
        name: supportMessages.name,
        orderNumber: supportMessages.orderNumber,
        excerpt: sql<string>`left(${supportMessages.message}, ${SUPPORT_EXCERPT_LENGTH})`,
      })
      .from(supportRequests)
      .innerJoin(supportMessages, eq(supportMessages.id, supportRequests.messageId))
      .where(
        and(
          open ? ne(supportRequests.status, 'done') : eq(supportRequests.status, 'done'),
          after === undefined
            ? undefined
            : open
              ? gt(supportRequests.id, after)
              : lt(supportRequests.id, after),
        ),
      )
      .orderBy(open ? asc(supportRequests.id) : desc(supportRequests.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const names = await this.staffNames.namesOf(
      page.flatMap(({ request }) => request.assigneeId ?? []),
    );
    const last = page.at(-1);
    return {
      items: page.map(({ request, name, orderNumber, excerpt }) => ({
        ...summaryOf(request, names),
        name,
        orderNumber,
        excerpt,
      })),
      nextCursor:
        rows.length > limit && last !== undefined ? encodeCursor({ id: last.request.id }) : null,
    };
  }

  async count(): Promise<SupportRequestCount> {
    return {
      waiting: await this.db.$count(supportRequests, eq(supportRequests.status, 'waiting')),
    };
  }

  async get(id: string): Promise<SupportRequest> {
    const [row] = await this.db
      .select({ request: supportRequests, message: supportMessages })
      .from(supportRequests)
      .innerJoin(supportMessages, eq(supportMessages.id, supportRequests.messageId))
      .where(eq(supportRequests.id, id));
    if (row === undefined) throw notFound('request');
    const { request, message } = row;
    const names = await this.staffNames.namesOf(
      request.assigneeId === null ? [] : [request.assigneeId],
    );
    return {
      ...summaryOf(request, names),
      version: request.version,
      doneAt: request.doneAt?.toISOString() ?? null,
      name: message.name,
      email: message.email,
      message: message.message,
      orderNumber: message.orderNumber,
      locale: message.locale,
    };
  }

  /**
   * Whoever takes or finishes a request becomes its person, also in a colleague's place; giving it
   * back leaves it without one. `version` stops two people from taking the same one unawares.
   */
  async change(
    id: string,
    { version: seen, status }: ChangeSupportRequest,
    context: StaffContext,
  ): Promise<SupportRequest> {
    await this.db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(supportRequests)
        .where(eq(supportRequests.id, id))
        .for('update');
      if (current === undefined) throw notFound('request');
      if (current.version !== seen) throw staleVersion('request', current.version);
      const assigneeId = status === 'waiting' ? null : context.actorId;
      if (current.status === status && current.assigneeId === assigneeId) return;
      await tx
        .update(supportRequests)
        .set({
          status,
          assigneeId,
          doneAt: status === 'done' ? sql`now()` : null,
          version: current.version + 1,
        })
        .where(eq(supportRequests.id, id));
      await this.audit.record(
        {
          action: 'support.request_changed',
          entityType: 'support_request',
          entityId: id,
          changes: {
            status: { from: current.status, to: status },
            assigneeId: { from: current.assigneeId, to: assigneeId },
          },
        },
        context,
        tx,
      );
    });
    return this.get(id);
  }
}

function summaryOf(
  { id, kind, status, createdAt, assigneeId }: typeof supportRequests.$inferSelect,
  names: ReadonlyMap<string, string>,
) {
  return {
    id,
    kind,
    status,
    createdAt: createdAt.toISOString(),
    assignee: assigneeId === null ? null : { id: assigneeId, name: names.get(assigneeId) ?? '' },
  };
}
