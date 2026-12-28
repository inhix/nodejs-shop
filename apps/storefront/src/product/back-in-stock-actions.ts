'use server';

import {
  backInStockRequestSchema,
  stopBackInStockRequestSchema,
  userSchema,
} from '@shop/contracts';
import { toApiError } from '@shop/next-session/api-error';

import type { AuthFormState } from '../account/form-actions';
import { invalid, localeOf, refill, refused, send } from '../account/form-actions';
import { getApiClient } from '../api-client';

/** Puts the address on the waiting list of a sold-out variant (#751). */
export async function askForBackInStock(
  _previous: AuthFormState,
  form: FormData,
): Promise<AuthFormState> {
  const values = refill(form, ['email']);
  const body = backInStockRequestSchema.safeParse({
    variantId: form.get('variantId'),
    email: form.get('email'),
    locale: localeOf(form),
  });
  if (!body.success) return invalid(body.error, values);
  const client = await getApiClient();
  const answer = await send(() =>
    client.POST('/store/back-in-stock-requests', { body: body.data }),
  );
  if (!('response' in answer)) return { at: Date.now(), formError: answer.code, values };
  if (!answer.response.ok) {
    return refused(toApiError(answer.error, answer.response), answer.response, values);
  }
  return { at: Date.now(), done: true, values: { email: body.data.email } };
}

/** The signed-in customer's email for that form, which stands on a page cached for everyone. */
export async function myEmail(): Promise<string | null> {
  const client = await getApiClient();
  const answer = await send(() => client.GET('/me'));
  if (!('response' in answer) || !answer.response.ok) return null;
  const me = userSchema.safeParse(answer.data);
  return me.success ? me.data.email : null;
}

export type StopResult = 'stopped' | 'invalid' | 'error';

/** The link in the email: takes its address off every waiting list. */
export async function stopBackInStock(token: unknown): Promise<StopResult> {
  const body = stopBackInStockRequestSchema.safeParse({ token });
  if (!body.success) return 'invalid';
  const client = await getApiClient();
  const answer = await send(() =>
    client.POST('/store/back-in-stock-requests/stop', { body: body.data }),
  );
  if (!('response' in answer)) return 'error';
  if (answer.response.ok) return 'stopped';
  const { code } = toApiError(answer.error, answer.response);
  return code === 'invalid_stop_token' ? 'invalid' : 'error';
}
