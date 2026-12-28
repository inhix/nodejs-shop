/** The API's refusals staff can do something about; any other is `generic`. */
const REFUSALS = ['staff_note_not_yours', 'forbidden', 'unavailable'] as const;

export type StaffNoteRefusal = (typeof REFUSALS)[number] | 'generic';

export function staffNoteRefusalOf(code: string): StaffNoteRefusal {
  return REFUSALS.find((known) => known === code) ?? 'generic';
}

/** What adding or deleting a note came to: message keys, translated by the form. */
export interface StaffNoteState {
  readonly action?: 'add' | 'remove';
  readonly result?: 'done' | StaffNoteRefusal;
  /** Nothing was written; nothing was sent. */
  readonly invalid?: boolean;
  /** The note as typed, to refill the form after a refusal. */
  readonly typed?: string;
}
