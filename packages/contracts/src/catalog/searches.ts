import { z } from 'zod';

import { localeSchema } from '../common/localized-text.js';

/** Popular searches (ADR 0035): texts many customers searched for, never who. */

/** "Часто шукають" in the empty search panel, and beside the suggestions while typing (#395). */
export const MAX_POPULAR_SEARCHES = 5;
export const MAX_SUGGESTED_SEARCHES = 3;

/** Longer searches are never counted, so never shown. */
export const MAX_POPULAR_SEARCH_LENGTH = 60;

/** `GET /store/popular-searches`: most searched first; empty until there are enough searches. */
export const storePopularSearchesSchema = z
  .object({ items: z.array(z.string()).max(MAX_POPULAR_SEARCHES) })
  .meta({ id: 'StorePopularSearches' });

export type StorePopularSearches = z.infer<typeof storePopularSearchesSchema>;

export const adminHiddenSearchSchema = z
  .object({
    id: z.uuid(),
    /** Lower-case, as searches are counted. */
    query: z.string(),
    createdAt: z.iso.datetime(),
  })
  .meta({ id: 'AdminHiddenSearch' });

export type AdminHiddenSearch = z.infer<typeof adminHiddenSearchSchema>;

/** `GET /admin/searches`. */
export const adminSearchesSchema = z
  .object({
    /** The 50 most searched that customers may be shown, with the last 30 days' count. */
    popular: z.array(
      z.object({ query: z.string(), locale: localeSchema, searches: z.int().min(1) }),
    ),
    /** Hidden by staff, newest first. */
    hidden: z.array(adminHiddenSearchSchema),
  })
  .meta({ id: 'AdminSearches' });

export type AdminSearches = z.infer<typeof adminSearchesSchema>;

/** `POST /admin/searches/hidden`: hides the text in both languages, in any case or punctuation. */
export const hideSearchRequestSchema = z
  .strictObject({ query: z.string().trim().min(2).max(MAX_POPULAR_SEARCH_LENGTH) })
  .meta({ id: 'HideSearchRequest' });

export type HideSearchRequest = z.infer<typeof hideSearchRequestSchema>;
