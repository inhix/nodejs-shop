'use server';

import { createCodBlockRequestSchema, uuidInputSchema } from '@shop/contracts';
import { refresh } from 'next/cache';

import { getApiClient } from '../api-client';
import { refusalFrom } from './api-refusal';
import { codBlockRefusalOf } from './cod-block-state';
import type { CodBlockState } from './cod-block-state';

/**
 * Blocks cash on delivery for the order's phone, with a reason (#429). The page is loaded again
 * after any answer: a colleague may have blocked it first.
 */
async function blockCod(form: FormData): Promise<CodBlockState> {
  const reason = form.get('blockReason');
  const typed = typeof reason === 'string' ? reason.slice(0, 1000) : '';
  const body = createCodBlockRequestSchema.safeParse({
    phone: form.get('phone'),
    reason: typed.trim(),
  });
  if (!body.success) return { action: 'block', invalid: true, typed };
  const client = await getApiClient();
  const refusal = await refusalFrom(() => client.POST('/admin/cod-blocks', { body: body.data }));
  refresh();
  return refusal === null
    ? { action: 'block', result: 'done' }
    : { action: 'block', result: codBlockRefusalOf(refusal), typed };
}

/** Lifts one block. The API keeps its record; lifting it twice changes nothing. */
async function liftCod(form: FormData): Promise<CodBlockState> {
  const id = uuidInputSchema.safeParse(form.get('blockId'));
  if (!id.success) return { action: 'lift', result: 'generic' };
  const client = await getApiClient();
  const refusal = await refusalFrom(() =>
    client.DELETE('/admin/cod-blocks/{id}', { params: { path: { id: id.data } } }),
  );
  refresh();
  return { action: 'lift', result: refusal === null ? 'done' : codBlockRefusalOf(refusal) };
}

/** Both forms share one action, so the page has one result to show. */
export async function changeCodBlock(
  _previous: CodBlockState,
  form: FormData,
): Promise<CodBlockState> {
  return form.has('blockId') ? liftCod(form) : blockCod(form);
}
