import type { LocalizedText } from '@shop/contracts';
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

/** A template's fields as its form types them, both languages of each. */
export interface TypedField {
  readonly uk: string;
  readonly en: string;
}

const typedFieldsSchema = z.array(z.object({ uk: z.string(), en: z.string() }));

/** They travel as JSON in one form field. A row left empty is no field. */
export function typedFieldsIn(text: string): TypedField[] {
  try {
    const fields = typedFieldsSchema.catch([]).parse(JSON.parse(text));
    return fields.filter(({ uk, en }) => `${uk}${en}`.trim() !== '');
  } catch {
    return [];
  }
}

export function fieldsText(fields: readonly LocalizedText[]): string {
  return JSON.stringify(fields.map(({ uk, en = '' }) => ({ uk, en })));
}
