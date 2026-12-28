import { fibreSchema, FIBRES, LOCALES } from '@shop/contracts';
import type { AdminProduct, Fibre } from '@shop/contracts';
import { z } from 'zod';

import { kopiykasOf } from '../staff/kopiykas';
import { fieldIn, fieldsWith, inEvery, textFrom } from '../staff/languages';

/**
 * The fabric details as the form holds them (#456). The composition and the extra rows are lists,
 * so each travels as JSON in one field.
 */

/** Each fibre with its share as typed, in the fibre list's order; those left empty are absent. */
export type TypedComposition = readonly (readonly [Fibre, string])[];

const compositionSchema = z.array(z.tuple([fibreSchema, z.string()]));

const extraRowSchema = z.object({
  labelUk: z.string(),
  valueUk: z.string(),
  labelEn: z.string(),
  valueEn: z.string(),
  // A page opened before there was Russian sends none; its rows are not to be lost for that.
  labelRu: z.string().default(''),
  valueRu: z.string().default(''),
});

export type TypedExtraRow = z.infer<typeof extraRowSchema>;

export const EMPTY_ROW: TypedExtraRow = {
  ...fieldsWith('label', null),
  ...fieldsWith('value', null),
};

function parsed<T>(schema: z.ZodType<T[]>, text: string): T[] {
  try {
    return schema.catch([]).parse(JSON.parse(text));
  } catch {
    return [];
  }
}

export const compositionIn = (text: string): TypedComposition => parsed(compositionSchema, text);
export const extraRowsIn = (text: string): TypedExtraRow[] => parsed(z.array(extraRowSchema), text);

export function compositionText(shares: TypedComposition): string {
  const typed = new Map(shares);
  return JSON.stringify(
    FIBRES.flatMap((fibre) => {
      const share = typed.get(fibre)?.trim() ?? '';
      return share === '' ? [] : [[fibre, share]];
    }),
  );
}

export function extraText(rows: readonly TypedExtraRow[]): string {
  return JSON.stringify(
    rows.filter((row) => Object.values(row).some((text) => text.trim() !== '')),
  );
}

export const DETAIL_FIELDS = [
  'composition',
  'widthCm',
  'densityGsm',
  'pattern',
  ...inEvery('care'),
  'extra',
] as const;

export type DetailField = (typeof DETAIL_FIELDS)[number];

/** Saved details as the form's fields hold them. */
export function detailFieldsOf({ details }: AdminProduct): Record<DetailField, string> {
  return {
    composition: compositionText(
      (details?.composition ?? []).map(({ fibre, percent }) => [fibre, String(percent)]),
    ),
    widthCm: String(details?.widthCm ?? ''),
    densityGsm: String(details?.densityGsm ?? ''),
    pattern: details?.pattern ?? '',
    ...fieldsWith('care', details?.care),
    extra: extraText(
      (details?.extra ?? []).map(({ label, value }) => ({
        ...fieldsWith('label', label),
        ...fieldsWith('value', value),
      })),
    ),
  };
}

/** The typed details as the API takes them: whole, with `null` for what is empty. Not yet checked. */
export function detailsInput(typed: Readonly<Record<DetailField, string>>) {
  const composition = compositionIn(typed.composition);
  return {
    composition:
      composition.length === 0
        ? null
        : composition.map(([fibre, share]) => ({ fibre, percent: wholeNumber(share) })),
    widthCm: typed.widthCm === '' ? null : wholeNumber(typed.widthCm),
    densityGsm: typed.densityGsm === '' ? null : wholeNumber(typed.densityGsm),
    pattern: typed.pattern === '' ? null : typed.pattern,
    care: typed.careUk === '' ? null : textFrom(typed, 'care'),
    // A row without a value is a field of a template nobody filled (#719): there is nothing to save.
    extra: extraRowsIn(typed.extra)
      .filter((row) => LOCALES.some((language) => row[fieldIn(language, 'value')].trim() !== ''))
      .map((row) => ({
        label: textFrom(row, 'label'),
        value: textFrom(row, 'value'),
      })),
  };
}

/** A sample's price as the API takes it; `null` for no samples. */
export function samplePriceInput(typed: string) {
  return typed === '' ? null : { amount: kopiykasOf(typed), currency: 'UAH' };
}

function wholeNumber(typed: string): number {
  return /^\d{1,4}$/.test(typed.trim()) ? Number(typed) : Number.NaN;
}
