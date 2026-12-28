import { LOCALES } from '@shop/contracts';
import type { Locale, LocalizedText } from '@shop/contracts';
import { z } from 'zod';

/** The API's refusals staff can do something about; any other is `generic`. */
const PROBLEMS = [
  'details_template_taken',
  'stale_version',
  'not_found',
  'forbidden',
  'unavailable',
] as const;

export type TemplateProblem =
  (typeof PROBLEMS)[number] | 'name_invalid' | 'fields_required' | 'fields_invalid' | 'generic';

export function templateProblemOf(code: string): TemplateProblem {
  return PROBLEMS.find((known) => known === code) ?? 'generic';
}

/** What the last try to save or delete a template came to: message keys under `Templates.problems`. */
export interface TemplateState {
  readonly saved?: boolean;
  readonly problem?: TemplateProblem;
  /** The name as typed, to refill the field after a refusal. */
  readonly name?: string;
}

/** A template's fields as its form types them, each in every language. */
export type TypedField = Readonly<Record<Locale, string>>;

const typedFieldsSchema = z.array(
  z.object({ uk: z.string(), en: z.string(), ru: z.string().default('') }),
);

/** They travel as JSON in one form field. A row left empty is no field. */
export function typedFieldsIn(text: string): TypedField[] {
  try {
    const fields = typedFieldsSchema.catch([]).parse(JSON.parse(text));
    return fields.filter((field) => LOCALES.some((language) => field[language].trim() !== ''));
  } catch {
    return [];
  }
}

export function typedField({ uk, en = '', ru = '' }: LocalizedText): TypedField {
  return { uk, en, ru };
}

export function fieldsText(fields: readonly LocalizedText[]): string {
  return JSON.stringify(fields.map(typedField));
}
