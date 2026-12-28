import { LOCALES, MAX_EXTRA_SPECS } from '@shop/contracts';
import type { Locale, LocalizedText } from '@shop/contracts';

import { fieldIn, fieldsWith, inEvery, localized } from '../staff/languages';
import {
  compositionIn,
  DETAIL_FIELDS,
  EMPTY_ROW,
  extraRowsIn,
  extraText,
} from './product-details-input';
import type { DetailField, TypedExtraRow } from './product-details-input';

/** The details as the form holds them. */
export type DetailValues = Readonly<Record<DetailField, string>>;

export interface Filled {
  readonly values: DetailValues;
  /** Rows the product did not have. */
  readonly added: number;
  /** Rows there was no room for. */
  readonly left: number;
}

const sameLabel = (a: TypedExtraRow, b: TypedExtraRow) =>
  a.labelUk.trim().toLowerCase() === b.labelUk.trim().toLowerCase();

/** The names of the form's rows: what a template of it holds. A name typed twice counts once. */
export function fieldsIn({ extra }: Pick<DetailValues, 'extra'>): LocalizedText[] {
  const rows = extraRowsIn(extra).filter(({ labelUk }) => labelUk.trim() !== '');
  return rows
    .filter((row, index) => rows.findIndex((other) => sameLabel(row, other)) === index)
    .map((row) => {
      const trimmed = LOCALES.map((language) => [language, row[fieldIn(language, 'label')].trim()]);
      return localized(Object.fromEntries(trimmed) as Record<Locale, string>);
    });
}

/** The form with rows for these fields, empty where the product had none. Nothing typed changes. */
export function withFields(values: DetailValues, fields: readonly LocalizedText[]): Filled {
  return withRows(
    values,
    fields.map((field) => ({ ...EMPTY_ROW, ...fieldsWith('label', field) })),
    (typed) => typed,
  );
}

/** The form with another product's details: what that one has takes the place of what was typed. */
export function withValues(values: DetailValues, from: DetailValues): Filled {
  const filled = { ...values };
  for (const name of DETAIL_FIELDS) if (from[name] !== '') filled[name] = from[name];
  // A care text is one fact in all its languages.
  if (from.careUk !== '') for (const name of inEvery('care')) filled[name] = from[name];
  if (compositionIn(from.composition).length === 0) filled.composition = values.composition;
  return withRows(
    { ...filled, extra: values.extra },
    extraRowsIn(from.extra),
    (_, copied) => copied,
  );
}

/** Whether a product has details to copy: its empty lists are texts too. */
export function hasDetails(values: DetailValues): boolean {
  return (
    compositionIn(values.composition).length > 0 ||
    extraRowsIn(values.extra).length > 0 ||
    DETAIL_FIELDS.some((name) => !['composition', 'extra'].includes(name) && values[name] !== '')
  );
}

function withRows(
  values: DetailValues,
  rows: readonly TypedExtraRow[],
  merge: (typed: TypedExtraRow, copied: TypedExtraRow) => TypedExtraRow,
): Filled {
  const typed = extraRowsIn(values.extra);
  const merged = typed.map((row) => {
    const copied = rows.find((other) => sameLabel(row, other));
    return copied === undefined ? row : merge(row, copied);
  });
  const missing = rows.filter((row) => !typed.some((other) => sameLabel(row, other)));
  const added = missing.slice(0, Math.max(0, MAX_EXTRA_SPECS - typed.length));
  return {
    values: { ...values, extra: extraText([...merged, ...added]) },
    added: added.length,
    left: missing.length - added.length,
  };
}
