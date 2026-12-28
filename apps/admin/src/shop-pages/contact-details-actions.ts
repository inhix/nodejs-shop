'use server';

import { adminContactDetailsSchema, saveContactDetailsRequestSchema } from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { refresh } from 'next/cache';

import { getApiClient } from '../api-client';
import { typedIn } from '../products/form-input';
import { textFrom } from '../staff/languages';
import { CONTACT_FIELDS } from './contact-details-state';
import type { ContactDetailsState, ContactField } from './contact-details-state';
import { pageProblemOf } from './page-form-state';

/** Saves the shop's phone, email and opening hours (#734). */
export async function saveContactDetails(
  _previous: ContactDetailsState,
  form: FormData,
): Promise<ContactDetailsState> {
  const typed = typedIn(form, CONTACT_FIELDS);
  const body = saveContactDetailsRequestSchema.safeParse({
    version: Number(form.get('version')),
    phone: typed.phone,
    email: typed.email,
    hours: textFrom(typed, 'hours'),
  });
  if (!body.success) {
    const refused = body.error.issues.map(({ path }) => fieldAt(path.map(String)));
    return { errors: [...new Set(refused)], typed };
  }
  const client = await getApiClient();
  const saved = await load(adminContactDetailsSchema, () =>
    client.PUT('/admin/contact-details', { body: body.data }),
  );
  if (saved.ok) {
    refresh();
    return { saved: true };
  }
  const { code, fieldErrors } = saved.error;
  if (fieldErrors?.some((error) => error.code === 'invalid_phone') === true) {
    return { errors: ['phone'], typed };
  }
  refresh();
  return { problem: pageProblemOf(code), typed };
}

function fieldAt([field, language]: string[]): ContactField {
  if (field === 'phone' || field === 'email') return field;
  return language === 'en' ? 'hoursEn' : language === 'ru' ? 'hoursRu' : 'hoursUk';
}
