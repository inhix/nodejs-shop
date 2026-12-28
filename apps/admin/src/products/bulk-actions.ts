'use server';

import {
  bulkProductPreviewRequestSchema,
  bulkProductPreviewSchema,
  bulkProductRequestSchema,
  bulkProductResponseSchema,
} from '@shop/contracts';
import type {
  BulkProductPreviewItem,
  BulkProductPreviewRequest,
  BulkProductRequest,
  BulkProductResult,
} from '@shop/contracts';
import { refresh } from 'next/cache';

import { getApiClient } from '../api-client';
import { refusalFrom } from '../orders/api-refusal';

export type BulkProblem = 'too_many_products' | 'unavailable' | 'generic';

/** What the change would do to the chosen products (#725). Saves nothing. */
export async function previewBulk(
  request: BulkProductPreviewRequest,
): Promise<readonly BulkProductPreviewItem[] | BulkProblem> {
  const body = bulkProductPreviewRequestSchema.safeParse(request);
  if (!body.success) return 'generic';
  const client = await getApiClient();
  let answer: unknown;
  const refusal = await refusalFrom(async () => {
    const sent = await client.POST('/admin/products/bulk/preview', { body: body.data });
    answer = sent.data;
    return sent;
  });
  if (refusal === 'too_many_products' || refusal === 'unavailable') return refusal;
  if (refusal !== null) return 'generic';
  return bulkProductPreviewSchema.safeParse(answer).data?.items ?? 'generic';
}

/**
 * Saves the shown values, or the old ones to take them back. `null` when nobody can say how much
 * was saved. The list behind is loaded again after any answer.
 */
export async function saveBulk(
  products: BulkProductRequest['products'],
): Promise<readonly BulkProductResult[] | null> {
  const body = bulkProductRequestSchema.safeParse({ products });
  if (!body.success) return null;
  const client = await getApiClient();
  let answer: unknown;
  const refusal = await refusalFrom(async () => {
    const sent = await client.POST('/admin/products/bulk', { body: body.data });
    answer = sent.data;
    return sent;
  });
  refresh();
  if (refusal !== null) return null;
  return bulkProductResponseSchema.safeParse(answer).data?.results ?? null;
}
