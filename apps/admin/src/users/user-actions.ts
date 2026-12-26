'use server';

import { changeRoleRequestSchema, deleteUserRequestSchema, uuidInputSchema } from '@shop/contracts';
import { refresh } from 'next/cache';

import { getApiClient } from '../api-client';
import { refusalFrom } from '../orders/api-refusal';
import { USER_ACTIONS, userRefusalOf } from './user-state';
import type { UserState } from './user-state';

/**
 * Changes the role, ends every session, removes the second factor (#482) or deletes a customer's
 * account (#597). The API decides who may. The forms share one action, so the page has one result
 * to show, and the page is loaded again after any answer: a colleague may have changed the account
 * meanwhile.
 */
export async function manageUser(_previous: UserState, form: FormData): Promise<UserState> {
  const action = USER_ACTIONS.find((known) => known === form.get('action'));
  const id = uuidInputSchema.safeParse(form.get('id'));
  if (action === undefined || !id.success) return { result: 'generic' };
  const params = { path: { id: id.data } };
  const client = await getApiClient();
  let refusal: string | null;
  if (action === 'role') {
    const body = changeRoleRequestSchema.safeParse({ role: form.get('role') });
    if (!body.success) return { action, result: 'generic' };
    refusal = await refusalFrom(() =>
      client.PUT('/admin/users/{id}/role', { params, body: body.data }),
    );
  } else if (action === 'sessions') {
    refusal = await refusalFrom(() => client.DELETE('/admin/users/{id}/sessions', { params }));
  } else if (action === 'delete') {
    const body = deleteUserRequestSchema.safeParse({ email: form.get('email') });
    if (!body.success) return { action, result: 'email_mismatch' };
    refusal = await refusalFrom(() =>
      client.POST('/admin/users/{id}/deletion', { params, body: body.data }),
    );
    // The email is the only field: refused, it is another person's.
    if (refusal === 'validation_error') refusal = 'email_mismatch';
  } else {
    refusal = await refusalFrom(() => client.DELETE('/admin/users/{id}/second-factor', { params }));
  }
  refresh();
  return { action, result: refusal === null ? 'done' : userRefusalOf(refusal) };
}
