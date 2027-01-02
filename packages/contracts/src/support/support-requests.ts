import { z } from 'zod';

import { versionSchema } from '../catalog/admin-categories.js';
import { localeSchema } from '../common/localized-text.js';
import { paginatedSchema, paginationQuerySchema } from '../common/pagination.js';

/** What a customer sent: a message from the contacts page (#695). Calls and chats follow (#620). */
export const SUPPORT_REQUEST_KINDS = ['message'] as const;
/** `taken`: somebody is on it. `done`: nothing is left to do. */
export const SUPPORT_REQUEST_STATUSES = ['waiting', 'taken', 'done'] as const;

export type SupportRequestKind = (typeof SUPPORT_REQUEST_KINDS)[number];
export type SupportRequestStatus = (typeof SUPPORT_REQUEST_STATUSES)[number];

/** How much of a message the list shows. */
export const SUPPORT_EXCERPT_LENGTH = 200;

const requestFields = {
  id: z.uuid(),
  kind: z.enum(SUPPORT_REQUEST_KINDS),
  status: z.enum(SUPPORT_REQUEST_STATUSES),
  createdAt: z.iso.datetime({ offset: true }),
  /** As the customer typed it: it may be wrong, or somebody else's order. */
  orderNumber: z.int().nullable(),
  /** How the customer signed. */
  name: z.string(),
  /** Who took it, or who finished it; `null` while it waits, and when nobody is known. */
  assignee: z.object({ id: z.uuid(), name: z.string() }).nullable(),
};

export const supportRequestSummarySchema = z
  .object({ ...requestFields, excerpt: z.string() })
  .meta({ id: 'SupportRequestSummary' });

export const supportRequestListSchema = paginatedSchema(supportRequestSummarySchema).meta({
  id: 'SupportRequestList',
});

export const supportRequestSchema = z
  .object({
    ...requestFields,
    version: versionSchema,
    email: z.string(),
    message: z.string(),
    /** The language of the page it was sent from. */
    locale: localeSchema,
    doneAt: z.iso.datetime({ offset: true }).nullable(),
  })
  .meta({ id: 'SupportRequest' });

/** `GET /admin/support-requests`: open ones, the longest waiting first, or done ones, newest first. */
export const supportRequestListQuerySchema = paginationQuerySchema.extend({
  state: z.enum(['open', 'done']).default('open'),
});

/** Take it (`taken`), finish it (`done`), or give it back (`waiting`). */
export const changeSupportRequestSchema = z
  .strictObject({ version: versionSchema, status: z.enum(SUPPORT_REQUEST_STATUSES) })
  .meta({ id: 'ChangeSupportRequest' });

/** How many requests nobody has taken yet. */
export const supportRequestCountSchema = z
  .object({ waiting: z.int().min(0) })
  .meta({ id: 'SupportRequestCount' });

export type SupportRequestSummary = z.infer<typeof supportRequestSummarySchema>;
export type SupportRequestList = z.infer<typeof supportRequestListSchema>;
export type SupportRequest = z.infer<typeof supportRequestSchema>;
export type SupportRequestListQuery = z.infer<typeof supportRequestListQuerySchema>;
export type ChangeSupportRequest = z.infer<typeof changeSupportRequestSchema>;
export type SupportRequestCount = z.infer<typeof supportRequestCountSchema>;
