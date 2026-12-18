import { Inject, Injectable, Logger } from '@nestjs/common';

import { envelopeSchema } from '../platform/outbox/outbox-event.js';
import type { EventEnvelope } from '../platform/outbox/outbox-event.js';
import type { JobHandler } from '../platform/queue/job-handler.js';
import { ShipmentsService } from './shipments.service.js';
import { shipmentRequested } from './shipping.events.js';
import type { ShipmentEventPayload } from './shipping.events.js';

/**
 * Creates a requested waybill the request itself could not (#249, ADR 0020: queue fallback when
 * Nova Poshta is down). Consumes `shipment.requested`, which every request writes, so it also
 * covers a request that crashed before calling. Idempotent: a created, refused or unconfirmed
 * shipment is left alone; one the request is still working on is tried again later.
 */
@Injectable()
export class CreateWaybillJob implements JobHandler<EventEnvelope<ShipmentEventPayload>> {
  readonly queue = 'shipping';
  readonly name = 'shipping.create_waybill';
  readonly consumes = shipmentRequested;
  readonly schema = envelopeSchema(shipmentRequested);

  private readonly logger = new Logger(CreateWaybillJob.name);

  constructor(@Inject(ShipmentsService) private readonly shipments: ShipmentsService) {}

  async handle(data: EventEnvelope<ShipmentEventPayload>): Promise<void> {
    const outcome = await this.shipments.process(data.payload.shipmentId);
    if (outcome === 'queued' || outcome === 'busy') {
      // Retried with backoff (ADR 0018); still queued after the last attempt, staff see it.
      throw new Error(`Waybill not created yet (${outcome}), shipment ${data.payload.shipmentId}`);
    }
    if (outcome === 'failed') {
      this.logger.warn({ shipmentId: data.payload.shipmentId }, 'Waybill refused; staff decide');
    }
    if (outcome === 'needs_check') {
      // Never retried: Nova Poshta may already hold the waybill (ADR 0020).
      this.logger.warn({ shipmentId: data.payload.shipmentId }, 'Waybill unconfirmed; staff check');
    }
  }
}
