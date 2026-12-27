import { z } from 'zod';

import { localeSchema } from '../common/localized-text.js';
import { lineTextSchema, longTextSchema } from '../common/text.js';
import { emailSchema } from '../users/users.js';

export const MAX_SUPPORT_MESSAGE_LENGTH = 3_000;

/** What a customer writes in the form on the contacts page (#695). */
export const supportMessageRequestSchema = z
  .strictObject({
    name: lineTextSchema(100),
    /** Where staff answer. Typed by the sender and never confirmed: nothing is sent to it. */
    email: emailSchema,
    message: longTextSchema(MAX_SUPPORT_MESSAGE_LENGTH),
    /** As typed: it may be wrong, or somebody else's order. */
    orderNumber: z.int().min(1).max(999_999_999).optional(),
    /** The language of the page, so staff know which one to answer in. */
    locale: localeSchema,
  })
  .meta({ id: 'SupportMessageRequest' });

export type SupportMessageRequest = z.infer<typeof supportMessageRequestSchema>;
