/** The API's refusals staff can do something about; any other is `generic`. */
const REFUSALS = ['not_found', 'forbidden', 'unavailable'] as const;

export type SearchRefusal = (typeof REFUSALS)[number] | 'generic';

export function searchRefusalOf(code: string): SearchRefusal {
  return REFUSALS.find((known) => known === code) ?? 'generic';
}

/** What the last press came to: message keys, translated by the page. */
export interface SearchState {
  readonly action?: 'hide' | 'show';
  readonly result?: 'done' | SearchRefusal;
  /** The search it was about, to name it in the message. */
  readonly query?: string;
  /** The typed text was refused; nothing was sent. */
  readonly invalid?: boolean;
  /** The text as typed, to refill the field after a refusal. */
  readonly typed?: string;
}
