import { z } from 'zod';

import { defineEvent } from '../platform/outbox/outbox-event.js';

const payloadSchema = z.strictObject({ messageId: z.uuid() });

export type SupportMessageReceived = z.infer<typeof payloadSchema>;

/** A customer wrote to the shop (#695). Only the ID: the outbox and the queue hold no personal data. */
export const supportMessageReceived = defineEvent('support.message_received', payloadSchema);
