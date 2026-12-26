'use server';

import {
  changePasswordRequestSchema,
  secondFactorCodeRequestSchema,
  sessionSchema,
  updateProfileRequestSchema,
  userSchema,
} from '@shop/contracts';
import { toApiError } from '@shop/next-session/api-error';
import { setSession } from '@shop/next-session/session';
import { refresh } from 'next/cache';
import { z } from 'zod';

import { getApiClient } from '../api-client';
import type { AuthFormState } from './form-actions';
import { invalid, PROFILE_FIELDS, refill, refused, send, waitOf } from './form-actions';

/** What a device form shows after its action (#336): `done`, or the API's code. */
export interface DeviceActionState {
  readonly at: number;
  readonly done?: boolean;
  readonly error?: string;
  /** With `rate_limited`: how long to wait, as in `AuthFormState`. */
  readonly retryAfterMinutes?: number;
  readonly retryAfterHours?: number;
}

/**
 * Changes the password (#336). The API ends every session of the account and answers a new one
 * for this browser, which is kept, so the customer stays signed in here and is signed out
 * everywhere else. A wrong current password and a breached new one come back as field errors.
 */
export async function changePassword(
  _previous: AuthFormState,
  form: FormData,
): Promise<AuthFormState> {
  const body = changePasswordRequestSchema.safeParse({
    currentPassword: form.get('currentPassword'),
    newPassword: form.get('newPassword'),
  });
  if (!body.success) return invalid(body.error, {});
  const client = await getApiClient();
  const answer = await send(() => client.POST('/me/password', { body: body.data }));
  if (!('response' in answer)) return { at: Date.now(), formError: answer.code };
  if (!answer.response.ok) {
    return refused(toApiError(answer.error, answer.response), answer.response, {});
  }
  const session = sessionSchema.safeParse(answer.data);
  // Changed, but the new session cannot be kept: this browser is signed out like the others.
  if (!session.success) return { at: Date.now(), formError: 'unauthenticated' };
  await setSession(session.data);
  return { at: Date.now(), done: true };
}

/**
 * The second factor of staff, before they change their password or end sessions here (#593). The API
 * answers with a session that passed it, which this browser keeps; the page then shows its form.
 */
export async function enterStaffCode(
  _previous: AuthFormState,
  form: FormData,
): Promise<AuthFormState> {
  const body = secondFactorCodeRequestSchema.safeParse({ code: form.get('code') });
  if (!body.success) return invalid(body.error, {});
  const client = await getApiClient();
  const answer = await send(() => client.POST('/me/second-factor/verify', { body: body.data }));
  if (!('response' in answer)) return { at: Date.now(), formError: answer.code };
  if (!answer.response.ok) {
    return refused(toApiError(answer.error, answer.response), answer.response, {});
  }
  const session = sessionSchema.safeParse(answer.data);
  if (!session.success) return { at: Date.now(), formError: 'unauthenticated' };
  await setSession(session.data);
  refresh();
  return { at: Date.now(), done: true };
}

/**
 * Saves the customer's name, patronymic and phone (#400). An emptied patronymic or phone is
 * removed. The form then shows what the API stored, or what was typed when it was refused.
 */
export async function updateProfile(
  _previous: AuthFormState,
  form: FormData,
): Promise<AuthFormState> {
  const typed = refill(form, PROFILE_FIELDS);
  const optional = (value: string | undefined) => (value?.trim() === '' ? null : value);
  const body = updateProfileRequestSchema.safeParse({
    ...typed,
    paternalName: optional(typed.paternalName),
    phone: optional(typed.phone),
  });
  if (!body.success) return invalid(body.error, typed);
  const client = await getApiClient();
  const answer = await send(() => client.PATCH('/me', { body: body.data }));
  if (!('response' in answer)) return { at: Date.now(), formError: answer.code, values: typed };
  if (!answer.response.ok) {
    return refused(toApiError(answer.error, answer.response), answer.response, typed);
  }
  // The other account pages and checkout show the new details too.
  refresh();
  const user = userSchema.safeParse(answer.data);
  if (!user.success) return { at: Date.now(), done: true };
  const { firstName, lastName, paternalName, phone } = user.data;
  return {
    at: Date.now(),
    done: true,
    values: { firstName, lastName, paternalName: paternalName ?? '', phone: phone ?? '' },
  };
}

/** Signs out one of the account's other devices (#336, decision 4). */
export async function signOutDevice(
  _previous: DeviceActionState,
  form: FormData,
): Promise<DeviceActionState> {
  const id = z.uuid().safeParse(form.get('sessionId'));
  if (!id.success) return { at: Date.now(), error: 'not_found' };
  const refusal = await endSession(id.data);
  if (refusal !== undefined) return { at: Date.now(), ...refusal };
  refresh();
  return { at: Date.now(), done: true };
}

/** "Вийти на всіх інших пристроях" (decision 4): one call, for however many there are (#484 Y3). */
export async function signOutOtherDevices(): Promise<DeviceActionState> {
  const client = await getApiClient();
  const answer = await send(() => client.DELETE('/me/sessions'));
  if (!('response' in answer)) return { at: Date.now(), error: answer.code };
  if (!answer.response.ok) {
    const error = toApiError(answer.error, answer.response);
    return { at: Date.now(), error: error.code, ...waitOf(error, answer.response) };
  }
  refresh();
  return { at: Date.now(), done: true };
}

/** Ends one session; the API's code and wait when it refused, `undefined` when it is gone. */
async function endSession(id: string): Promise<Omit<DeviceActionState, 'at'> | undefined> {
  const client = await getApiClient();
  const answer = await send(() => client.DELETE('/me/sessions/{id}', { params: { path: { id } } }));
  if (!('response' in answer)) return { error: answer.code };
  if (answer.response.ok || answer.response.status === 404) return undefined;
  const error = toApiError(answer.error, answer.response);
  return { error: error.code, ...waitOf(error, answer.response) };
}
