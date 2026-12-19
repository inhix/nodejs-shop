import { Inject, Injectable } from '@nestjs/common';

import { shipmentReturned } from '../shipping/shipping.events.js';
import type { ParcelEventPayload } from '../shipping/shipping.events.js';
import { envelopeSchema } from '../platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../platform/outbox/outbox-event.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { CodReceiptsService } from './cod-receipts.service.js';

/** The parcel came back uncollected (#303): its COD receipt draft goes, as Checkbox recommends. */
@Injectable()
export class DropCodDraftOnReturnJob implements JobHandler<EventEnvelope<ParcelEventPayload>> {
  readonly queue = 'fiscalization';
  readonly name = 'fiscalization.drop_cod_draft_returned';
  readonly consumes = shipmentReturned;
  readonly schema = envelopeSchema(shipmentReturned);

  constructor(@Inject(CodReceiptsService) private readonly cod: CodReceiptsService) {}

  async handle(data: EventEnvelope<ParcelEventPayload>): Promise<void> {
    await this.cod.dropDraft(data.payload.shipmentId);
  }
}
