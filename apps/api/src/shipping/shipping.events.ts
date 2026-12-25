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

/** Nova Poshta created the waybill (#303): a COD order's receipt draft is registered under it. */
export const shipmentWaybillCreated = defineEvent(
  'shipment.waybill_created',
  shipmentPayloadSchema,
);

/**
 * Staff cancelled the shipment (#303), its order stopped being packed before the waybill was made
 * (#470), or tracking found its waybill deleted at Nova Poshta: a COD receipt draft under its
 * waybill is dropped.
 */
export const shipmentCancelled = defineEvent('shipment.cancelled', shipmentPayloadSchema);

/**
 * A waybill may exist at Nova Poshta that the shop has no record of, so staff must look in the
 * Nova Poshta cabinet (ADR 0020): `outcome_unknown` when the create call timed out or its answer
 * could not be read; `claim_lost` when a waybill was created by a caller whose claim had expired,
 * so the row belongs to another attempt and that waybill (`waybillNumber`) may be a duplicate.
 */
const shipmentCheckPayloadSchema = z
  .object({
    shipmentId: z.uuid(),
    orderId: z.uuid(),
    reason: z.enum(['outcome_unknown', 'claim_lost']),
    waybillNumber: z.string().max(40).nullable(),
  })
  .strict();

export type ShipmentCheckEventPayload = z.infer<typeof shipmentCheckPayloadSchema>;

export const shipmentNeedsCheck = defineEvent('shipment.needs_check', shipmentCheckPayloadSchema);

/**
 * No waybill was made, and nobody was waiting for the answer (#470 S1): Nova Poshta `refused` it
 * for a job, or did not answer for a day and the shop `gave_up`. Staff are alerted.
 */
const shipmentFailedPayloadSchema = shipmentPayloadSchema.extend({
  reason: z.enum(['refused', 'gave_up']),
});

export type ShipmentFailedEventPayload = z.infer<typeof shipmentFailedPayloadSchema>;

export const shipmentFailed = defineEvent('shipment.failed', shipmentFailedPayloadSchema);

/** Payload of the parcel's events (#253): the order too, for consumers like emails (4j). */
const parcelPayloadSchema = z
  .object({ shipmentId: z.uuid(), orderId: z.uuid(), carrierStatusCode: z.string().max(10) })
  .strict();

export type ParcelEventPayload = z.infer<typeof parcelPayloadSchema>;

/** The carrier took the parcel. */
export const shipmentAccepted = defineEvent('shipment.accepted', parcelPayloadSchema);
/** It waits at the branch or in the locker. */
export const shipmentArrived = defineEvent('shipment.arrived', parcelPayloadSchema);
/** The customer collected it. */
export const shipmentDelivered = defineEvent('shipment.delivered', parcelPayloadSchema);
/** Refused or not collected: on its way back. */
export const shipmentReturning = defineEvent('shipment.returning', parcelPayloadSchema);
/** Back with the shop, or closed by staff: the customer will not get it (#433 R2). */
export const shipmentReturned = defineEvent('shipment.returned', parcelPayloadSchema);
/** Lost (destroyed): staff decide. */
export const shipmentLost = defineEvent('shipment.lost', parcelPayloadSchema);

/**
 * Tracking gave up on an unfinished parcel, so its order waits for staff (#433 R2, #470 S7):
 * `too_long` after 60 days, `waybill_gone` when Nova Poshta no longer knows its waybill.
 */
const trackingStoppedPayloadSchema = shipmentPayloadSchema.extend({
  reason: z.enum(['too_long', 'waybill_gone']),
});

export type TrackingStoppedEventPayload = z.infer<typeof trackingStoppedPayloadSchema>;

export const shipmentTrackingStopped = defineEvent(
  'shipment.tracking_stopped',
  trackingStoppedPayloadSchema,
);
