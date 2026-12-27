import type { FileProblem } from '../../images/upload-file';

/** The API's refusals staff can do something about; any other is `generic`. */
const PROBLEMS = ['not_an_image', 'storage_unavailable', 'forbidden', 'unavailable'] as const;

export type TextImageProblem = (typeof PROBLEMS)[number] | FileProblem | 'not_sent' | 'generic';

export function textImageProblemOf(code: string): TextImageProblem {
  return PROBLEMS.find((known) => known === code) ?? 'generic';
}
