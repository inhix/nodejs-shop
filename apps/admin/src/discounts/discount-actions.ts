'use server';

import {
  adminDiscountCodeSchema,
  createDiscountCodeRequestSchema,
  updateDiscountCodeRequestSchema,
} from '@shop/contracts';
import { load } from '@shop/next-session/api-result';
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { getApiClient } from '../api-client';
import { isDay } from '../orders/kyiv-day';
import { refusalFrom } from '../orders/api-refusal';
import { errorsOf, targetSchema, typedIn } from '../products/form-input';
import { DISCOUNT_FIELDS, discountProblemOf, rulesInput, valueInput } from './discount-input';
import type {
  DiscountDeleteState,
  DiscountField,
  DiscountFieldProblem,
  DiscountFormState,
  TypedDiscount,
} from './discount-input';

/** Creates a code, then opens its page (#487). */
export async function createDiscount(
  _previous: DiscountFormState,
  form: FormData,
): Promise<DiscountFormState> {
  const typed = typedIn(form, DISCOUNT_FIELDS);
  const body = createDiscountCodeRequestSchema.safeParse({
    code: typed.code,
    value: valueInput(typed),
    ...rulesInput(typed, { startsAt: '', endsAt: '' }),
  });
  if (!body.success) return { errors: fieldErrors(body.error.issues, typed), typed };
  const client = await getApiClient();
  const created = await load(adminDiscountCodeSchema, () =>
    client.POST('/admin/discount-codes', { body: body.data }),
  );
  if (created.ok) redirect(`/discounts/${created.data.id}?done=created`);
  const { code } = created.error;
  return code === 'discount_code_taken'
    ? { errors: { code }, typed }
    : { problem: discountProblemOf(code), typed };
}

const savedMomentSchema = z.iso.datetime().or(z.literal('')).catch('');

/** Saves a code's rules, and its value while nobody has used it (the form leaves it out then). */
export async function saveDiscount(
  _previous: DiscountFormState,
  form: FormData,
): Promise<DiscountFormState> {
  const typed = typedIn(form, DISCOUNT_FIELDS);
  const target = targetSchema.safeParse({ id: form.get('id'), version: form.get('version') });
  if (!target.success) return { problem: 'generic', typed };
  const { id, version } = target.data;
  const saved = {
    startsAt: savedMomentSchema.parse(form.get('startsAt')),
    endsAt: savedMomentSchema.parse(form.get('endsAt')),
  };
  const body = updateDiscountCodeRequestSchema.safeParse({
    version,
    ...(form.has('kind') && { value: valueInput(typed) }),
    ...rulesInput(typed, saved),
  });
  if (!body.success) return { errors: fieldErrors(body.error.issues, typed), typed };
  const client = await getApiClient();
  const refusal = await refusalFrom(() =>
    client.PATCH('/admin/discount-codes/{id}', { params: { path: { id } }, body: body.data }),
  );
  refresh();
  return refusal === null ? { saved: true } : { problem: discountProblemOf(refusal), typed };
}

/** Deletes a code nobody has used, then goes back to the list. */
export async function deleteDiscount(
  _previous: DiscountDeleteState,
  form: FormData,
): Promise<DiscountDeleteState> {
  const target = targetSchema.safeParse({ id: form.get('id'), version: form.get('version') });
  if (!target.success) return { problem: 'generic' };
  const { id, version } = target.data;
  const client = await getApiClient();
  const refusal = await refusalFrom(() =>
    client.DELETE('/admin/discount-codes/{id}', { params: { path: { id }, query: { version } } }),
  );
  // No refresh: with the new version the form above would save over a colleague's change.
  if (refusal !== null) return { problem: discountProblemOf(refusal) };
  redirect('/discounts?done=deleted');
}

const FIELDS: Readonly<Record<string, readonly [DiscountField, DiscountFieldProblem]>> = {
  code: ['code', 'code_format'],
  'value.kind': ['kind', 'kind_required'],
  'value.percent': ['value', 'percent_range'],
  'value.amount': ['value', 'amount_format'],
  minOrderAmount: ['minOrder', 'amount_format'],
  startsAt: ['startsOn', 'day_format'],
  maxRedemptions: ['maxRedemptions', 'uses_format'],
};

function fieldErrors(issues: readonly z.core.$ZodIssue[], typed: TypedDiscount) {
  return errorsOf<DiscountField, DiscountFieldProblem>(issues, (path) =>
    path === 'endsAt'
      ? ['endsOn', isDay(typed.endsOn) ? 'ends_before' : 'day_format']
      : (FIELDS[path] ?? ['note', 'note_invalid']),
  );
}
