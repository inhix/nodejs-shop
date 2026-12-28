import type { AdminVariant } from '@shop/contracts';

import { inEvery } from '../staff/languages';
import type { FileProblem } from '../images/upload-file';

/** The API's refusals staff can do something about; any other is `generic`. */
const PROBLEMS = [
  'not_an_image',
  'storage_unavailable',
  'stale_version',
  'images_changed',
  'unknown_variant',
  'not_found',
  'forbidden',
  'unavailable',
] as const;

export type PhotoProblem = (typeof PROBLEMS)[number] | FileProblem | 'not_sent' | 'generic';

export function photoProblemOf(code: string): PhotoProblem {
  return PROBLEMS.find((known) => known === code) ?? 'generic';
}

/** What the last move came to. */
export interface PhotoOrderState {
  readonly problem?: PhotoProblem;
  readonly moved?: { readonly place: number; readonly count: number };
  /** It was already first or last. */
  readonly edge?: boolean;
}

export const PHOTO_FIELDS = [...inEvery('alt'), 'variantId'] as const;
export type PhotoField = (typeof PHOTO_FIELDS)[number];
export type PhotoFieldProblem = 'alt_uk_required' | 'alt_invalid';

export interface PhotoFormState {
  readonly saved?: boolean;
  readonly problem?: PhotoProblem;
  readonly errors?: Readonly<Partial<Record<PhotoField, PhotoFieldProblem>>>;
  readonly typed?: Readonly<Record<PhotoField, string>>;
}

export interface PhotoDeleteState {
  readonly problem?: PhotoProblem;
}

/** One file of an upload: where it is, or why it was not added. */
export interface Upload {
  readonly name: string;
  readonly step: 'waiting' | 'sending' | 'added' | PhotoProblem;
}

/** How a variant is called in the photos' list and field. */
export function variantName({ attributes, sku }: AdminVariant): string {
  return Object.values(attributes).join(', ') || sku;
}
