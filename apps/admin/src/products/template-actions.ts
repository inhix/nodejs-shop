'use server';

import {
  createDetailsTemplateRequestSchema,
  updateDetailsTemplateRequestSchema,
} from '@shop/contracts';
import type { DetailsTemplate } from '@shop/contracts';
import { refresh } from 'next/cache';

import { getApiClient } from '../api-client';
import { refusalFrom } from '../orders/api-refusal';
import { targetSchema, typedIn } from './form-input';
import { localized } from './product-details-input';
import { templateProblemOf, typedFieldsIn } from './template-state';
import type { TemplateState } from './template-state';

/** Saves the template named by `id`, or a new one (#719). */
export async function saveTemplate(
  _previous: TemplateState,
  form: FormData,
): Promise<TemplateState> {
  const { name, fields } = typedIn(form, ['name', 'fields']);
  const typed = typedFieldsIn(fields);
  if (typed.length === 0) return { problem: 'fields_required', name };
  const body = createDetailsTemplateRequestSchema.safeParse({
    name,
    fields: typed.map(({ uk, en }) => localized(uk, en)),
  });
  if (!body.success) {
    const inName = body.error.issues.some(({ path }) => path[0] === 'name');
    return { problem: inName ? 'name_invalid' : 'fields_invalid', name };
  }
  const refusal = form.has('id') ? await change(form, body.data) : await add(body.data);
  refresh();
  return refusal === null ? { saved: true } : { problem: templateProblemOf(refusal), name };
}

type Content = Pick<DetailsTemplate, 'name' | 'fields'>;

async function add(body: Content): Promise<string | null> {
  const client = await getApiClient();
  return refusalFrom(() => client.POST('/admin/details-templates', { body }));
}

async function change(form: FormData, content: Content): Promise<string | null> {
  const target = targetSchema.safeParse({ id: form.get('id'), version: form.get('version') });
  if (!target.success) return 'generic';
  const { id, version } = target.data;
  const body = updateDetailsTemplateRequestSchema.parse({ version, ...content });
  const client = await getApiClient();
  return refusalFrom(() =>
    client.PATCH('/admin/details-templates/{id}', { params: { path: { id } }, body }),
  );
}

export async function deleteTemplate(
  _previous: TemplateState,
  form: FormData,
): Promise<TemplateState> {
  const target = targetSchema.safeParse({ id: form.get('id'), version: form.get('version') });
  if (!target.success) return { problem: 'generic' };
  const { id, version } = target.data;
  const client = await getApiClient();
  const refusal = await refusalFrom(() =>
    client.DELETE('/admin/details-templates/{id}', {
      params: { path: { id }, query: { version } },
    }),
  );
  refresh();
  return refusal === null ? { saved: true } : { problem: templateProblemOf(refusal) };
}
