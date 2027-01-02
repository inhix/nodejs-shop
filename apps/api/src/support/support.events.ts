import { z } from 'zod';

import { defineEvent } from '../platform/outbox/outbox-event.js';

const payloadSchema = z.strictObject({ messageId: z.uuid() });

export type SupportMessageReceived = z.infer<typeof payloadSchema>;

/** A customer wrote to the shop (#695). Only the ID: the outbox and the queue hold no personal data. */
export const supportMessageReceived = defineEvent('support.message_received', payloadSchema);

const requestReceivedSchema = z.strictObject({ requestId: z.uuid() });

export type SupportRequestReceived = z.infer<typeof requestReceivedSchema>;

/** Something new waits for staff, whatever its kind (#820). */
export const supportRequestReceived = defineEvent(
  'support.request_received',
  requestReceivedSchema,
);

/** More would be one reminder too long to act on; the rest gets the next one. */
export const MAX_REQUESTS_IN_REMINDER = 100;

const requestsWaitingSchema = z.strictObject({
  requestIds: z.array(z.uuid()).min(1).max(MAX_REQUESTS_IN_REMINDER),
});

export type SupportRequestsWaiting = z.infer<typeof requestsWaitingSchema>;

/** Nobody took these in time; written once for each request. */
export const supportRequestsWaiting = defineEvent(
  'support.requests_waiting',
  requestsWaitingSchema,
);
