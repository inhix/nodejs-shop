import type { AdminContactDetails } from '@shop/contracts';

import { fieldsWith, inEvery } from '../staff/languages';
import type { PageProblem } from './page-form-state';

export const CONTACT_FIELDS = ['phone', 'email', ...inEvery('hours')] as const;
export type ContactField = (typeof CONTACT_FIELDS)[number];

/** What the last try to save came to. */
export interface ContactDetailsState {
  readonly saved?: boolean;
  readonly problem?: PageProblem;
  readonly errors?: readonly ContactField[];
  readonly typed?: Readonly<Record<ContactField, string>>;
}

export function contactValues({ phone, email, hours }: AdminContactDetails) {
  return { phone, email, ...fieldsWith('hours', hours) };
}
