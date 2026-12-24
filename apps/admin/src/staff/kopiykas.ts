/**
 * A price as staff type it ("1 250,50", "300") in kopiykas; `null` when it is not one. Read digit
 * by digit, never through a float.
 */
export function kopiykasOf(typed: string): number | null {
  const match = /^(\d{1,9})(?:[.,](\d{1,2}))?$/.exec(typed.replaceAll(/\s/g, ''));
  if (match === null) return null;
  const [, hryvnias = '', kopiykas = ''] = match;
  return Number(hryvnias + kopiykas.padEnd(2, '0'));
}
