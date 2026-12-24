/** A number as typed in Ukraine: `0,8` as well as `0.8`. Anything else is not a number. */
export function parcelNumber(typed: string): number {
  return /^\d+([.,]\d+)?$/.test(typed) ? Number(typed.replace(',', '.')) : Number.NaN;
}
