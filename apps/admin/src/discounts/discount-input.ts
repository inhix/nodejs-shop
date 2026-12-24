import type { AdminDiscountCode } from '@shop/contracts';
import { moneyToDecimal } from '@shop/ui';

import { isDay, kyivDayOf, startOfKyivDay } from '../orders/kyiv-day';
import { kopiykasOf } from '../staff/kopiykas';

export const DISCOUNT_FIELDS = [
  'code',
  'kind',
  'value',
  'minOrder',
  'startsOn',
  'endsOn',
  'maxRedemptions',
  'active',
  'note',
] as const;

export type DiscountField = (typeof DISCOUNT_FIELDS)[number];
export type TypedDiscount = Readonly<Record<DiscountField, string>>;

/** Why a field was refused: message keys under `DiscountForm.errors`. */
export type DiscountFieldProblem =
  | 'code_format'
  | 'discount_code_taken'
  | 'kind_required'
  | 'percent_range'
  | 'amount_format'
  | 'day_format'
  | 'ends_before'
  | 'uses_format'
  | 'note_invalid';

const PROBLEMS = [
  'stale_version',
  'discount_code_used',
  'not_found',
  'forbidden',
  'unavailable',
] as const;

export type DiscountProblem = (typeof PROBLEMS)[number] | 'generic';

export function discountProblemOf(code: string): DiscountProblem {
  return PROBLEMS.find((known) => known === code) ?? 'generic';
}

/** What the last try to save came to. */
export interface DiscountFormState {
  readonly saved?: boolean;
  readonly problem?: DiscountProblem;
  readonly errors?: Readonly<Partial<Record<DiscountField, DiscountFieldProblem>>>;
  readonly typed?: TypedDiscount;
}

export interface DiscountDeleteState {
  readonly problem?: DiscountProblem;
}

/** The first and the last day a code works, in Kyiv. */
export function daysOf({ startsAt, endsAt }: Pick<AdminDiscountCode, 'startsAt' | 'endsAt'>) {
  return {
    startsOn: startsAt === null ? '' : kyivDayOf(startsAt),
    // The API's end is the first moment the code no longer works.
    endsOn: endsAt === null ? '' : kyivDayOf(new Date(Date.parse(endsAt) - 1).toISOString()),
  };
}

const decimal = (amount: number) =>
  moneyToDecimal({ amount, currency: 'UAH' }).replace('.', ',').replace(/,00$/, '');

/** A saved code as the form's fields hold it; without one, a new form. */
export function discountFieldsOf(code?: AdminDiscountCode): Record<DiscountField, string> {
  if (code === undefined) {
    return {
      code: '',
      kind: 'percent',
      value: '',
      minOrder: '',
      startsOn: '',
      endsOn: '',
      maxRedemptions: '',
      active: 'on',
      note: '',
    };
  }
  const { value, minOrder } = code;
  return {
    code: code.code,
    kind: value.kind,
    value: value.kind === 'percent' ? String(value.percent) : decimal(value.amount),
    minOrder: minOrder.amount === 0 ? '' : decimal(minOrder.amount),
    ...daysOf(code),
    maxRedemptions: code.maxRedemptions === null ? '' : String(code.maxRedemptions),
    active: code.active ? 'on' : 'off',
    note: code.note ?? '',
  };
}

const wholeNumber = (typed: string) => {
  const text = typed.replaceAll(/\s/g, '');
  return /^\d{1,9}$/.test(text) ? Number(text) : typed;
};

/** What a code takes off, as the API takes it. Not yet checked. */
export function valueInput({ kind, value }: TypedDiscount) {
  return kind === 'percent'
    ? { kind, percent: wholeNumber(value.replace(/%$/, '')) }
    : { kind, amount: kopiykasOf(value) };
}

/** When the saved code starts and ends; both empty for a new one. */
export interface SavedWindow {
  readonly startsAt: string;
  readonly endsAt: string;
}

/**
 * The typed rules as the API takes them. Not yet checked: what is not a day or a number stays as
 * typed, so it is refused and never taken as "no limit". A day left as it was keeps its saved
 * moment, which another tool may have set to an hour.
 */
export function rulesInput(typed: TypedDiscount, saved: SavedWindow) {
  const kept = daysOf({ startsAt: saved.startsAt || null, endsAt: saved.endsAt || null });
  const moment = (day: string, before: string, was: string, daysLater: number) => {
    if (day === '') return null;
    if (day === before) return was;
    return isDay(day) ? startOfKyivDay(day, daysLater) : day;
  };
  return {
    minOrderAmount: typed.minOrder === '' ? 0 : kopiykasOf(typed.minOrder),
    startsAt: moment(typed.startsOn, kept.startsOn, saved.startsAt, 0),
    endsAt: moment(typed.endsOn, kept.endsOn, saved.endsAt, 1),
    maxRedemptions: typed.maxRedemptions === '' ? null : wholeNumber(typed.maxRedemptions),
    active: typed.active !== 'off',
    note: typed.note === '' ? null : typed.note,
  };
}
