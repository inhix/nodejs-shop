'use server';

import { changeSupportRequestSchema, idParamsSchema, supportRequestSchema } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { refresh } from 'next/cache';

import { getApiClient } from '../api-client';
import { requestProblem } from './request-state';
import type { RequestState } from './request-state';

/** Takes, finishes or gives back a request (#820), and shows it as it is now. */
export async function changeRequest(
  _previous: RequestState,
  form: FormData,
): Promise<RequestState> {
  const path = idParamsSchema.safeParse({ id: form.get('id') });
  const body = changeSupportRequestSchema.safeParse({
    version: Number(form.get('version')),
    status: form.get('status'),
  });
  if (!path.success || !body.success) return { problem: 'generic' };
  const client = await getApiClient();
  const changed = await load(supportRequestSchema, () =>
    client.PUT('/admin/support-requests/{id}/status', {
      params: { path: path.data },
      body: body.data,
    }),
  );
  refresh();
  return changed.ok ? {} : { problem: requestProblem(changed.error.code) };
}
