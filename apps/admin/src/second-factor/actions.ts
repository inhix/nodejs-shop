'use server';

import {
  recoveryCodesSchema,
  secondFactorCodeRequestSchema,
  secondFactorConfirmedSchema,
  secondFactorSetupSchema,
  sessionSchema,
  startSecondFactorRequestSchema,
} from '@shop/contracts';
import type { SecondFactorCodeRequest, SecondFactorSetup } from '@shop/contracts';
import { retryAfterMinutes } from '@shop/next-session/api-error';
import { load } from '@shop/next-session/api-result';
import { setSession } from '@shop/next-session/session';
import { redirect } from 'next/navigation';
import type { z } from 'zod';

import { getApiClient } from '../api-client';
import { staffNextPath } from '../staff/sign-in-state';
import { refusedBy } from './problem';
import type { Refused, SecondFactorProblem } from './problem';

/**
 * The step after the password (ADR 0037): the API answers with a new session, one that passed
 * the second factor. Then on to `next`.
 */
export async function enterCode(_previous: Refused | null, form: FormData): Promise<Refused> {
  const body = typedCode(form);
  if ('problem' in body) return body;
  const client = await getApiClient();
  const answer = await ask(sessionSchema, () => client.POST('/me/second-factor/verify', { body }));
  if ('problem' in answer) return answer;
  await setSession(answer);
  redirect(staffNextPath(form.get('next')) ?? '/');
}

/** Starts a set-up. The key goes to the browser in this answer only: no URL, cookie or log. */
export async function startSetup(form: FormData): Promise<SecondFactorSetup | Refused> {
  const typed = form.get('currentPassword');
  if (typed === '') return { problem: 'passwordMissing' };
  const body = startSecondFactorRequestSchema.safeParse({ currentPassword: typed });
  if (!body.success) return { problem: 'incorrectPassword' };
  const client = await getApiClient();
  return ask(secondFactorSetupSchema, () => client.POST('/me/second-factor', { body: body.data }));
}

/** Turns it on. Every session ends, so this browser keeps the new one the API sends. */
export async function confirmSetup(form: FormData): Promise<readonly string[] | Refused> {
  const body = typedCode(form);
  if ('problem' in body) return body;
  const client = await getApiClient();
  const answer = await ask(
    secondFactorConfirmedSchema,
    () => client.POST('/me/second-factor/confirm', { body }),
    'confirmLost',
  );
  if ('problem' in answer) return answer;
  await setSession(answer.session);
  return answer.recoveryCodes;
}

export async function replaceRecoveryCodes(form: FormData): Promise<readonly string[] | Refused> {
  const body = typedCode(form);
  if ('problem' in body) return body;
  const client = await getApiClient();
  const answer = await ask(
    recoveryCodesSchema,
    () => client.POST('/me/second-factor/recovery-codes', { body }),
    'newCodesLost',
  );
  return 'problem' in answer ? answer : answer.recoveryCodes;
}

function typedCode(form: FormData): SecondFactorCodeRequest | Refused {
  const typed = form.get('code');
  if (typeof typed !== 'string' || typed.trim() === '') return { problem: 'codeMissing' };
  const body = secondFactorCodeRequestSchema.safeParse({ code: typed });
  // Too long to be a code: the API would refuse its shape.
  return body.success ? body.data : { problem: 'incorrectCode' };
}

/** One API call. A session that ended meanwhile (signed out elsewhere, reset) goes to sign-in. */
async function ask<T extends object>(
  schema: z.ZodType<T>,
  call: () => Promise<{ data?: unknown; error?: unknown; response: Response }>,
  lost?: SecondFactorProblem,
): Promise<T | Refused> {
  let minutes = 1;
  const loaded = await load(schema, async () => {
    const answer = await call();
    minutes = retryAfterMinutes(answer.response);
    return answer;
  });
  if (loaded.ok) return loaded.data;
  if (loaded.error.status === 401) redirect('/login?expired=1');
  return refusedBy(loaded.error, minutes, lost);
}
