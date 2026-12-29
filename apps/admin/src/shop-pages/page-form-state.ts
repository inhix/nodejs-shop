import { hasBraces, LOCALES, pageTextProblem } from '@shop/contracts';
import type { EditedPage } from '@shop/contracts';
import type { z } from 'zod';

import { fieldIn } from '../staff/languages';
import type { FormTexts } from '../staff/languages';
import { fieldsOf } from './page-fields';

/** Why a field was refused: `problem` is a message key under `Pages.errors`. */
export interface FieldRefusal {
  readonly problem: 'required' | 'too_long' | 'invalid' | 'image' | 'placeholder' | 'braces';
  /** `too_long` only: the most characters it takes. */
  readonly max?: number;
}

const PROBLEMS = [
  'stale_version',
  'start_texts_unavailable',
  'not_found',
  'forbidden',
  'unavailable',
] as const;

export type PageProblem = (typeof PROBLEMS)[number] | 'generic';

export function pageProblemOf(code: string): PageProblem {
  return PROBLEMS.find((known) => known === code) ?? 'generic';
}

/** What the last try to save came to. */
export interface PageFormState {
  readonly saved?: boolean;
  readonly problem?: PageProblem;
  readonly errors?: Readonly<Record<string, FieldRefusal>>;
  /** What was typed, to refill the form after a refusal. */
  readonly typed?: FormTexts;
  readonly printing?: boolean;
}

export interface RestoreState {
  readonly problem?: PageProblem;
}

/** The refused fields of `texts`, by their name in the form. */
export function refusedFields(
  page: EditedPage,
  issues: readonly z.core.$ZodIssue[],
  typed: FormTexts,
): Record<string, FieldRefusal> {
  const refused: Record<string, FieldRefusal> = {};
  for (const issue of issues) {
    const [, where, ...path] = issue.path.map(String);
    const language = LOCALES.find((locale) => locale === where);
    const field = fieldsOf(page).find((one) => one.path === path.join('.'));
    if (language === undefined || field === undefined) continue;
    const name = fieldIn(language, field.name);
    refused[name] ??= refusal(page, issue, typed[name] ?? '');
  }
  return refused;
}

function refusal(page: EditedPage, issue: z.core.$ZodIssue, text: string): FieldRefusal {
  if (text === '') return { problem: 'required' };
  if (issue.code === 'too_big') return { problem: 'too_long', max: Number(issue.maximum) };
  if (page === 'home') return { problem: hasBraces(text) ? 'braces' : 'invalid' };
  return { problem: pageTextProblem(text) ?? 'invalid' };
}
