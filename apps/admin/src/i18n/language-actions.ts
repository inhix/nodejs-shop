'use server';

import { cookies } from 'next/headers';

import { getApiClient } from '../api-client';
import { languageCookie } from './language-cookie';
import type { StaffLanguage } from './languages';
import { staffLanguage } from './languages';

/**
 * Shows the admin in another language, here at once and on other devices from their next sign-in.
 * An account that could not be changed does not take the language away from this device.
 */
export async function chooseLanguage(language: StaffLanguage): Promise<void> {
  // An action's arguments come from the browser, whatever their type says.
  const chosen = staffLanguage(language);
  const { name, value, options } = languageCookie(chosen);
  (await cookies()).set(name, value, options);
  const client = await getApiClient();
  try {
    await client.PATCH('/me', { body: { locale: chosen } });
  } catch {
    // Unreachable: the next change, or sign-in, settles it.
  }
}
