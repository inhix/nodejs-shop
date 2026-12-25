import { Inject, Injectable } from '@nestjs/common';

import { envelopeSchema } from '../platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../platform/outbox/outbox-event.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { refundRequested } from './payments.events.js';
import type { RefundEventPayload } from './payments.events.js';
import { RefundsService } from './refunds.service.js';

/**
 * Sends a card refund to its provider (#255; staff-initiated refunds are queued, CLAUDE.md).
 * Retried with backoff only while the provider does not answer; a refusal is final and logged
 * for staff. `processing` is left to reconciliation. `in_flight` is retried too: the other run may
 * have died, and then only a later try sends the refund (#423 M13).
 */
@Injectable()
export class RefundJob implements JobHandler<EventEnvelope<RefundEventPayload>> {
  readonly queue = 'payments';
  readonly name = 'payments.refund';
  readonly consumes = refundRequested;
  readonly schema = envelopeSchema(refundRequested);

  constructor(@Inject(RefundsService) private readonly refunds: RefundsService) {}

  async handle(data: EventEnvelope<RefundEventPayload>): Promise<void> {
    const outcome = await this.refunds.process(data.payload.refundId);
    if (outcome === 'retry') {
      throw new Error(`Refund ${data.payload.refundId} not sent yet: the provider did not answer`);
    }
    if (outcome === 'in_flight') {
      throw new Error(`Refund ${data.payload.refundId} is held by another run; checking later`);
    }
  }
}
