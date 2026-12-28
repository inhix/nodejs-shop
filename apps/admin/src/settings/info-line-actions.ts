'use server';

import { adminInfoLineSchema, saveInfoLineRequestSchema } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { refresh } from 'next/cache';

import { getApiClient } from '../api-client';
import { typedIn } from '../products/form-input';
import { textFrom, typedAnywhere } from '../staff/languages';
import { INFO_LINE_FIELDS, infoLineField, infoLineProblem } from './info-line-state';
import type { InfoLineState } from './info-line-state';

/** Saves the line above the shop's header (#735). */
export async function saveInfoLine(
  _previous: InfoLineState,
  form: FormData,
): Promise<InfoLineState> {
  const typed = { ...typedIn(form, INFO_LINE_FIELDS), shown: form.get('shown') === 'on' };
  const body = saveInfoLineRequestSchema.safeParse({
    version: Number(form.get('version')),
    shown: typed.shown,
    text: typedAnywhere(typed, 'line') ? textFrom(typed, 'line') : null,
    link: typed.link === '' ? null : typed.link,
  });
  if (!body.success) {
    const refused = body.error.issues.map(({ path }) => infoLineField(path));
    return { errors: [...new Set(refused)], typed };
  }
  const client = await getApiClient();
  const saved = await load(adminInfoLineSchema, () =>
    client.PUT('/admin/info-line', { body: body.data }),
  );
  if (saved.ok) {
    refresh();
    return { saved: true };
  }
  const { code, fieldErrors } = saved.error;
  if (fieldErrors?.some((error) => error.code === 'not_shop_page') === true) {
    return { errors: ['link'], typed };
  }
  refresh();
  return { problem: infoLineProblem(code), typed };
}
