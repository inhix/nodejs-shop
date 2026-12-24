/** Kopiykas in a hryvnia. */
const HRYVNIA = 100;

/**
 * Where a chart's axis ends for its largest value, in kopiykas: the next round
 * number of hryvnias (1, 2, 3, 4, 5, 6 or 8 and zeros), whose half is easy to read too.
 */
export function axisMax(largest: number): number {
  const hryvnias = Math.max(largest / HRYVNIA, 10);
  const power = 10 ** Math.floor(Math.log10(hryvnias));
  const step = [1, 2, 3, 4, 5, 6, 8].find((factor) => factor * power >= hryvnias) ?? 10;
  return step * power * HRYVNIA;
}
