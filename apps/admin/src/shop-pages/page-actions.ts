'use server';

import {
  EDITED_PAGES,
  OPTIONAL_LOCALES,
  restorePageRequestSchema,
  saveHomePageRequestSchema,
  saveTextPageRequestSchema,
} from '@shop/contracts';
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { getApiClient } from '../api-client';
import { refusalFrom } from '../orders/api-refusal';
import { typedIn } from '../products/form-input';
import { namesOf, textsFrom } from './page-fields';
import { pageProblemOf, refusedFields } from './page-form-state';
import type { PageFormState, RestoreState } from './page-form-state';

const pageSchema = z.enum(EDITED_PAGES);

/** Saves the front page or a page of the footer, in every language (#734). */
export async function savePage(_previous: PageFormState, form: FormData): Promise<PageFormState> {
  const page = pageSchema.safeParse(form.get('page')).data;
  if (page === undefined) return { problem: 'generic' };
  const typed = typedIn(form, namesOf(page));
  const printing = form.get('printing') === 'on';
  const common = {
    version: Number(form.get('version')),
    texts: textsFrom(page, typed),
    checked: OPTIONAL_LOCALES.filter((language) => form.getAll('checked').includes(language)),
  };
  const client = await getApiClient();
  let refusal: string | null;
  if (page === 'home') {
    const body = saveHomePageRequestSchema.safeParse({ ...common, printing });
    if (!body.success) {
      return { errors: refusedFields(page, body.error.issues, typed), typed, printing };
    }
    refusal = await refusalFrom(() => client.PUT('/admin/home-page', { body: body.data }));
  } else {
    const body = saveTextPageRequestSchema.safeParse(common);
    if (!body.success) return { errors: refusedFields(page, body.error.issues, typed), typed };
    refusal = await refusalFrom(() =>
      client.PUT('/admin/pages/{page}', { params: { path: { page } }, body: body.data }),
    );
  }
  refresh();
  if (refusal !== null) return { problem: pageProblemOf(refusal), typed, printing };
  return { saved: true };
}

/** Brings an earlier version back, as a new one. */
export async function restorePage(_previous: RestoreState, form: FormData): Promise<RestoreState> {
  const page = pageSchema.safeParse(form.get('page')).data;
  const body = restorePageRequestSchema.safeParse({
    version: Number(form.get('version')),
    restore: Number(form.get('restore')),
  });
  if (page === undefined || !body.success) return { problem: 'generic' };
  const client = await getApiClient();
  const refusal = await refusalFrom(() =>
    client.POST('/admin/page-versions/{page}/restore', {
      params: { path: { page } },
      body: body.data,
    }),
  );
  if (refusal === null) redirect(`/pages/${page}?restored=${String(body.data.version + 1)}`);
  refresh();
  return { problem: pageProblemOf(refusal) };
}
