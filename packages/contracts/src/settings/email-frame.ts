import { z } from 'zod';

import { contactDetailsSchema } from './pages.js';

/**
 * What the storefront knows and the emails show around their text (ADR 0062), at `EMAIL_FRAME_PATH`
 * on the storefront. For the worker, so not in the API's OpenAPI document.
 */
export const emailFrameSchema = z.object({
  names: z.object({ uk: z.string(), en: z.string(), ru: z.string() }),
  /** `email-logo.png` of the shop's folder (ADR 0045), at its address on the storefront. */
  logo: z
    .object({
      path: z.string().regex(/^\/shop-files\/email-logo\.png\?v=[0-9a-f]+$/),
      width: z.number().positive(),
      height: z.number().positive(),
    })
    .nullable(),
  /** From the storefront's settings: they count until an administrator saves others. */
  contactDetails: contactDetailsSchema,
});

export type EmailFrameParts = z.infer<typeof emailFrameSchema>;

export const EMAIL_FRAME_PATH = '/api/email-frame';
