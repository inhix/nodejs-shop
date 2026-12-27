import { z } from 'zod';

import { slugSchema } from '../common/localized-text.js';

/**
 * What the worker tells the storefront to forget (#643), at `SHOP_REFRESH_PATH`: some products'
 * pages, under every address they have or had, or all it keeps. Between the shop's own servers,
 * so it is not in the API's OpenAPI document.
 */
export const shopRefreshRequestSchema = z.union([
  z.strictObject({ products: z.array(slugSchema).min(1).max(1_000) }),
  z.strictObject({ everything: z.literal(true) }),
]);

export type ShopRefreshRequest = z.infer<typeof shopRefreshRequestSchema>;

/** On the storefront; the secret goes as a bearer token. */
export const SHOP_REFRESH_PATH = '/api/refresh';
