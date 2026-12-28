'use server';

import { supportMessageRequestSchema, withoutInvisible } from '@shop/contracts';
import { toApiError } from '@shop/next-session/api-error';

import type { AuthFormState } from '../account/form-actions';
import { invalid, localeOf, refused, send } from '../account/form-actions';
import { getApiClient } from '../api-client';
import { MESSAGE_FIELDS, TRAP_FIELD } from './message-fields';

/** More than any field takes, so a refused form still shows what was typed. */
const REFILL_LENGTH = 10_000;

/** Sends what a visitor wrote on the contacts page to the shop (#695). */
export async function sendMessage(
  _previous: AuthFormState,
  form: FormData,
): Promise<AuthFormState> {
  // A person never sees this field. The answer looks like success, so a bot learns nothing.
  if (typed(form, TRAP_FIELD) !== '') return { at: Date.now(), done: true };

  const values = Object.fromEntries(
    MESSAGE_FIELDS.map((name) => [name, typed(form, name).slice(0, REFILL_LENGTH)]),
  );
  const orderNumber = typed(form, 'orderNumber').replace(/[\s№#]/g, '');
  const body = supportMessageRequestSchema.safeParse({
    name: withoutInvisible(typed(form, 'name')),
    email: typed(form, 'email'),
    // Forms send line breaks as two characters, and the field counts them as one.
    message: withoutInvisible(typed(form, 'message')).replaceAll('\r\n', '\n'),
    ...(orderNumber !== '' && {
      orderNumber: /^\d+$/.test(orderNumber) ? Number(orderNumber) : orderNumber,
    }),
    locale: localeOf(form),
  });
  if (!body.success) return invalid(body.error, values);

  const client = await getApiClient();
  const answer = await send(() => client.POST('/store/support-messages', { body: body.data }));
  if (!('response' in answer)) return { at: Date.now(), formError: answer.code, values };
  if (!answer.response.ok) {
    return refused(toApiError(answer.error, answer.response), answer.response, values);
  }
  return { at: Date.now(), done: true };
}

function typed(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}
