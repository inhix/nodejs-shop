import { Inject, Injectable } from '@nestjs/common';

import { shipmentWaybillCreated } from '../shipping/shipping.events.js';
import type { ShipmentEventPayload } from '../shipping/shipping.events.js';
import { envelopeSchema } from '../platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../platform/outbox/outbox-event.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { CodReceiptsService } from './cod-receipts.service.js';

/**
 * Registers a COD order's receipt draft under its new waybill (#303): the provider fiscalizes it
 * when the customer collects the parcel. On the fiscalization queue, one job at a time. As many
 * attempts as a receipt: a register that cannot take it now is not a refusal (#472).
 */
@Injectable()
export class RegisterCodDraftJob implements JobHandler<EventEnvelope<ShipmentEventPayload>> {
  readonly queue = 'fiscalization';
  readonly name = 'fiscalization.register_cod_draft';
  readonly consumes = shipmentWaybillCreated;
  readonly schema = envelopeSchema(shipmentWaybillCreated);
  readonly attempts = 12;

  constructor(@Inject(CodReceiptsService) private readonly cod: CodReceiptsService) {}

  async handle(data: EventEnvelope<ShipmentEventPayload>): Promise<void> {
    await this.cod.registerDraft(data.payload.shipmentId);
  }
}
