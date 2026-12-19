import { Inject, Injectable } from '@nestjs/common';

import { shipmentCancelled } from '../shipping/shipping.events.js';
import type { ShipmentEventPayload } from '../shipping/shipping.events.js';
import { envelopeSchema } from '../platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../platform/outbox/outbox-event.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { CodReceiptsService } from './cod-receipts.service.js';

/** Staff cancelled the shipment (#303): its COD receipt draft goes, so it can never be fiscalized. */
@Injectable()
export class DropCodDraftOnCancelJob implements JobHandler<EventEnvelope<ShipmentEventPayload>> {
  readonly queue = 'fiscalization';
  readonly name = 'fiscalization.drop_cod_draft_cancelled';
  readonly consumes = shipmentCancelled;
  readonly schema = envelopeSchema(shipmentCancelled);

  constructor(@Inject(CodReceiptsService) private readonly cod: CodReceiptsService) {}

  async handle(data: EventEnvelope<ShipmentEventPayload>): Promise<void> {
    await this.cod.dropDraft(data.payload.shipmentId);
  }
}
