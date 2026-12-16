import { z } from 'zod';

import { defineEvent } from '../platform/outbox/outbox-event.js';

/** The shipping module's domain events (#249). IDs only (#157). */
const shipmentPayloadSchema = z.object({ shipmentId: z.uuid(), orderId: z.uuid() }).strict();

export type ShipmentEventPayload = z.infer<typeof shipmentPayloadSchema>;

/**
 * Staff asked for a waybill. Written with the shipment, so the `shipping.create_waybill` job
 * creates it if the request's own call to Nova Poshta did not (ADR 0020: queue fallback).
 */
export const shipmentRequested = defineEvent('shipment.requested', shipmentPayloadSchema);
