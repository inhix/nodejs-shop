import { z } from 'zod';

import { localeSchema } from '../common/localized-text.js';
import { emailSchema } from '../users/users.js';

/** "Tell me when it's back" on a sold-out variant's page (#751, ADR 0055). */
export const backInStockRequestSchema = z
  .strictObject({
    variantId: z.uuid(),
    /** Typed by the visitor and not confirmed: it gets one email, with a link to get no more. */
    email: emailSchema,
    /** The language of the page, which the email is written in. */
    locale: localeSchema,
  })
  .meta({ id: 'BackInStockRequest' });

export type BackInStockRequest = z.infer<typeof backInStockRequestSchema>;

/** The link in that email: takes its address off every waiting list. */
export const stopBackInStockRequestSchema = z
  .strictObject({ token: z.string().trim().min(16).max(1_000) })
  .meta({ id: 'StopBackInStockRequest' });

export type StopBackInStockRequest = z.infer<typeof stopBackInStockRequestSchema>;
