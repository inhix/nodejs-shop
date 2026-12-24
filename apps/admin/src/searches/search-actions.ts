'use server';

import { hideSearchRequestSchema, uuidInputSchema } from '@shop/contracts';
import { refresh } from 'next/cache';

import { getApiClient } from '../api-client';
import { refusalFrom } from '../orders/api-refusal';
import { searchRefusalOf } from './search-state';
import type { SearchState } from './search-state';

/**
 * Hides a search from customers, or shows a hidden one again (#488). All the forms share one
 * action, so the page has one result to show, and the page is loaded again after any answer.
 */
export async function changeSearch(_previous: SearchState, form: FormData): Promise<SearchState> {
  const sent = form.get('query');
  const query = typeof sent === 'string' ? sent.trim().slice(0, 200) : '';
  return form.has('id') ? showAgain(form, query) : hide(query, form.has('typed'));
}

async function hide(query: string, typed: boolean): Promise<SearchState> {
  const keep = typed ? { typed: query } : {};
  const body = hideSearchRequestSchema.safeParse({ query });
  if (!body.success) return { action: 'hide', invalid: true, ...keep };
  const client = await getApiClient();
  const refusal = await refusalFrom(() =>
    client.POST('/admin/searches/hidden', { body: body.data }),
  );
  refresh();
  return refusal === null
    ? { action: 'hide', result: 'done', query }
    : { action: 'hide', result: searchRefusalOf(refusal), ...keep };
}

async function showAgain(form: FormData, query: string): Promise<SearchState> {
  const id = uuidInputSchema.safeParse(form.get('id'));
  if (!id.success) return { action: 'show', result: 'generic' };
  const client = await getApiClient();
  const refusal = await refusalFrom(() =>
    client.DELETE('/admin/searches/hidden/{id}', { params: { path: { id: id.data } } }),
  );
  refresh();
  return { action: 'show', result: refusal === null ? 'done' : searchRefusalOf(refusal), query };
}
