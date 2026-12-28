'use server';

import { saveLanguagesRequestSchema } from '@shop/contracts';
import type { SaveLanguagesRequest } from '@shop/contracts';
import { refresh } from 'next/cache';

import { getApiClient } from '../api-client';
import { refusalFrom } from '../orders/api-refusal';
import { settingsRefusalOf } from './contact-links-state';
import type { SettingsRefusal } from './contact-links-state';

export interface LanguagesState {
  readonly result?: 'done' | SettingsRefusal;
}

/** Saves which languages of the shop are off (#729). */
export async function saveLanguages(
  _previous: LanguagesState,
  input: SaveLanguagesRequest,
): Promise<LanguagesState> {
  const body = saveLanguagesRequestSchema.safeParse(input);
  if (!body.success) return { result: 'generic' };
  const client = await getApiClient();
  const refusal = await refusalFrom(() => client.PUT('/admin/languages', { body: body.data }));
  // Not after a refusal: with a newer version the next save would undo a colleague's change.
  if (refusal !== null) return { result: settingsRefusalOf(refusal) };
  refresh();
  return { result: 'done' };
}
