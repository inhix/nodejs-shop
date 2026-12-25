/** Why nothing was printed: keys under `PrintWaybills.problems` in the messages. */
const PROBLEMS = [
  'waybill_not_printable',
  'carrier_unavailable',
  'shipping_not_configured',
  'forbidden',
] as const;

export type PrintProblem = (typeof PROBLEMS)[number] | 'generic';

export function printProblemOf(code: unknown): PrintProblem {
  return PROBLEMS.find((known) => known === code) ?? 'generic';
}

/** The page that says it: printing opens in a tab of its own, so an answer needs a page too. */
export function notPrintedHref(problem: PrintProblem): string {
  return `/waybills/not-printed?${new URLSearchParams({ problem }).toString()}`;
}
