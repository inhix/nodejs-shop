import type { AdminInfoLine } from '@shop/contracts';

import { fieldsWith, inEvery } from '../staff/languages';

export const INFO_LINE_FIELDS = [...inEvery('line'), 'link'] as const;
export type InfoLineField = (typeof INFO_LINE_FIELDS)[number];

const PROBLEMS = ['stale_version', 'forbidden', 'unavailable'] as const;
export type InfoLineProblem = (typeof PROBLEMS)[number] | 'generic';

export type InfoLineValues = Readonly<Record<InfoLineField, string>> & { readonly shown: boolean };

/** What the last try to save came to. */
export interface InfoLineState {
  readonly saved?: boolean;
  readonly problem?: InfoLineProblem;
  readonly errors?: readonly InfoLineField[];
  readonly typed?: InfoLineValues;
}

export function infoLineValues({ shown, text, link }: AdminInfoLine): InfoLineValues {
  return { shown, link: link ?? '', ...fieldsWith('line', text) };
}

export function infoLineProblem(code: string | undefined): InfoLineProblem {
  return PROBLEMS.find((problem) => problem === code) ?? 'generic';
}

/** The field an issue of the request is about. */
export function infoLineField([field, language]: readonly PropertyKey[]): InfoLineField {
  if (field === 'link') return 'link';
  return language === 'en' ? 'lineEn' : language === 'ru' ? 'lineRu' : 'lineUk';
}
