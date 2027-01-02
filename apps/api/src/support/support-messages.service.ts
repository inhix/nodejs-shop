import { Inject, Injectable } from '@nestjs/common';
import type { SupportMessageRequest } from '@shop/contracts';
import { eq, inArray, lt, sql } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import { supportMessageReceived, supportRequestReceived } from './support.events.js';
import { supportMessages, supportRequests } from './support.schema.js';

/** How long a message is kept (#695); the privacy policy says it too. */
export const SUPPORT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

export type SupportMessage = typeof supportMessages.$inferSelect;

@Injectable()
export class SupportMessagesService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(OutboxService) private readonly outbox: OutboxService,
  ) {}

  /** Stores the message as a request to staff; the email and the alert follow from the queue. */
  async receive(message: SupportMessageRequest): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(supportMessages)
        .values({ ...message, orderNumber: message.orderNumber ?? null })
        .returning({ id: supportMessages.id });
      if (row === undefined) throw new Error('The message was not stored');
      const [request] = await tx
        .insert(supportRequests)
        .values({ kind: 'message', messageId: row.id })
        .returning({ id: supportRequests.id });
      if (request === undefined) throw new Error('The request was not stored');
      await this.outbox.write(
        supportMessageReceived,
        { aggregateType: 'support_message', aggregateId: row.id, payload: { messageId: row.id } },
        tx,
      );
      await this.outbox.write(
        supportRequestReceived,
        {
          aggregateType: 'support_request',
          aggregateId: request.id,
          payload: { requestId: request.id },
        },
        tx,
      );
    });
  }

  async find(id: string): Promise<SupportMessage | undefined> {
    const [row] = await this.db.select().from(supportMessages).where(eq(supportMessages.id, id));
    return row;
  }

  /**
   * Deletes up to `limit` messages older than `SUPPORT_RETENTION_MS`, with their requests; returns
   * how many. By ID: a UUIDv7 starts with its time, so this needs no index.
   */
  async deleteOld(limit: number): Promise<number> {
    const batch = this.db
      .select({ id: supportMessages.id })
      .from(supportMessages)
      .where(
        lt(supportMessages.id, sql`uuidv7(${-SUPPORT_RETENTION_MS} * interval '1 millisecond')`),
      )
      .limit(limit);
    const deleted = await this.db
      .delete(supportMessages)
      .where(inArray(supportMessages.id, batch))
      .returning({ id: supportMessages.id });
    return deleted.length;
  }
}
