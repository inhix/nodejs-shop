import type { FileProblem } from '../images/upload-file';

/** The API's refusals staff can do something about; any other is `generic`. */
const PROBLEMS = [
  'not_an_image',
  'stale_version',
  'storage_unavailable',
  'not_found',
  'forbidden',
  'unavailable',
] as const;

export type PhotoProblem = (typeof PROBLEMS)[number] | FileProblem | 'not_sent' | 'generic';

export function photoProblemOf(code: string): PhotoProblem {
  return PROBLEMS.find((known) => known === code) ?? 'generic';
}

/** What the last upload or removal came to. */
export interface PhotoState {
  readonly done?: 'saved' | 'removed';
  readonly problem?: PhotoProblem;
}
