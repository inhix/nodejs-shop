'use server';

import {
  adminProductListQuerySchema,
  adminProductListSchema,
  adminProductSchema,
  uuidInputSchema,
} from '@shop/contracts';
import { load } from '@shop/next-session/api-result';

import { getApiClient } from '../api-client';
import type { DetailValues } from './details-fill';
import { detailFieldsOf } from './product-details-input';

export interface CopySource {
  readonly id: string;
  readonly name: string;
}

/** How many products a search shows: with more, a longer text finds the one meant. */
const FOUND = 10;

/** Products to copy the details of (#719), by name or SKU; `null` when the shop did not answer. */
export async function findCopySources(text: string): Promise<readonly CopySource[] | null> {
  const query = adminProductListQuerySchema.safeParse({ q: text, limit: FOUND });
  if (!query.success) return [];
  const client = await getApiClient();
  const found = await load(adminProductListSchema, () =>
    client.GET('/admin/products', { params: { query: query.data } }),
  );
  return found.ok ? found.data.items.map(({ id, name }) => ({ id, name: name.uk })) : null;
}

/** A product's details as the form holds them; `null` when it is gone or the shop did not answer. */
export async function detailsToCopy(productId: string): Promise<DetailValues | null> {
  const id = uuidInputSchema.safeParse(productId);
  if (!id.success) return null;
  const client = await getApiClient();
  const product = await load(adminProductSchema, () =>
    client.GET('/admin/products/{id}', { params: { path: { id: id.data } } }),
  );
  return product.ok ? detailFieldsOf(product.data) : null;
}
