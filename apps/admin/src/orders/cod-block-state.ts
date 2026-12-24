/** The API's refusals staff can do something about; any other is `generic`. */
const REFUSALS = ['cod_block_exists', 'forbidden', 'unavailable'] as const;

export type CodBlockRefusal = (typeof REFUSALS)[number] | 'generic';

export function codBlockRefusalOf(code: string): CodBlockRefusal {
  return REFUSALS.find((known) => known === code) ?? 'generic';
}

/** What the last block or unblock came to: message keys, translated by the form. */
export interface CodBlockState {
  readonly action?: 'block' | 'lift';
  readonly result?: 'done' | CodBlockRefusal;
  /** The reason was refused; nothing was sent. */
  readonly invalid?: boolean;
  /** The reason as typed, to refill the form after a refusal. */
  readonly typed?: string;
}
