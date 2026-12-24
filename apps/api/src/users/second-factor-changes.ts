import { Inject, Injectable } from '@nestjs/common';

import type { Transaction } from '../database/drizzle.js';
import { AuditService } from '../platform/audit/audit.service.js';
import { OutboxService } from '../platform/outbox/outbox.service.js';
import { userSecondFactorChanged } from './users.events.js';
import type { SecondFactorChange } from './users.events.js';

/** `actorId` is `null` for the operator's command. */
export interface ChangedBy {
  readonly actorId: string | null;
  readonly requestId: string;
}

/**
 * Records a change of someone's second factor (ADR 0037): the audit entry, and the event behind
 * the email that tells them (#473). Always both, in the transaction that makes the change.
 */
@Injectable()
export class SecondFactorChanges {
  constructor(
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
  ) {}

  async record(
    change: SecondFactorChange,
    userId: string,
    by: ChangedBy,
    tx: Transaction,
  ): Promise<void> {
    await this.audit.record(
      { action: `second_factor.${change}`, entityType: 'user', entityId: userId },
      by,
      tx,
    );
    await this.outbox.write(
      userSecondFactorChanged,
      { aggregateType: 'user', aggregateId: userId, payload: { userId, change } },
      tx,
    );
  }
}
