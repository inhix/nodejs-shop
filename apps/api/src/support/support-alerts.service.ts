import { Inject, Injectable } from '@nestjs/common';
import type { SupportRequestKind } from '@shop/contracts';
import { and, asc, eq, inArray, isNull, lte } from 'drizzle-orm';

import { DRIZZLE } from '../database/database.module.js';
import type { Database } from '../database/drizzle.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import { OpeningHoursService } from '../settings/opening-hours.service.js';
import { MAX_REQUESTS_IN_REMINDER, supportRequestsWaiting } from './support.events.js';
import { supportMessages, supportRequests } from './support.schema.js';

/** How long a request may wait, in opening hours, before staff are reminded (#620, Q6). */
export const REMIND_AFTER_MS = 10 * 60 * 1000;

/** What an alert may say about a request: nothing about the customer (ADR 0057). */
export interface WaitingRequest {
  readonly id: string;
  readonly kind: SupportRequestKind;
  /** As the customer typed it. */
  readonly orderNumber: number | null;
}

/** What the worker needs to tell staff about requests. */
@Injectable()
export class SupportAlertsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Database,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(OpeningHoursService) private readonly openingHours: OpeningHoursService,
  ) {}

  /** Those of the requests that nobody has taken, the oldest first. */
  async stillWaiting(ids: readonly string[]): Promise<WaitingRequest[]> {
    return this.db
      .select({
        id: supportRequests.id,
        kind: supportRequests.kind,
        orderNumber: supportMessages.orderNumber,
      })
      .from(supportRequests)
      .leftJoin(supportMessages, eq(supportMessages.id, supportRequests.messageId))
      .where(and(inArray(supportRequests.id, [...ids]), eq(supportRequests.status, 'waiting')))
      .orderBy(asc(supportRequests.id));
  }

  isOpen(at: Date): Promise<boolean> {
    return this.openingHours.openSince(at).then((since) => since !== null);
  }

  /**
   * Starts one reminder for all requests that have waited too long; how many. Each request is in
   * one reminder only. Time while the shop is closed does not count: what came in at night is due
   * ten minutes after opening.
   */
  async remind(now: Date): Promise<number> {
    const due = new Date(now.getTime() - REMIND_AFTER_MS);
    const openSince = await this.openingHours.openSince(now);
    if (openSince === null || openSince > due) return 0;
    return this.db.transaction(async (tx) => {
      const waiting = tx
        .select({ id: supportRequests.id })
        .from(supportRequests)
        .where(
          and(
            eq(supportRequests.status, 'waiting'),
            isNull(supportRequests.remindedAt),
            // Since it came in, or was given back: nothing else changes one nobody was reminded of.
            lte(supportRequests.updatedAt, due),
          ),
        )
        .orderBy(asc(supportRequests.id))
        .limit(MAX_REQUESTS_IN_REMINDER)
        .for('update', { skipLocked: true });
      const reminded = await tx
        .update(supportRequests)
        .set({ remindedAt: now })
        .where(inArray(supportRequests.id, waiting))
        .returning({ id: supportRequests.id });
      const requestIds = reminded.map(({ id }) => id).sort();
      const [first] = requestIds;
      if (first === undefined) return 0;
      await this.outbox.write(
        supportRequestsWaiting,
        { aggregateType: 'support_request', aggregateId: first, payload: { requestIds } },
        tx,
      );
      return requestIds.length;
    });
  }
}
