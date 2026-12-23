/** The only country code the shop accepts (#232), shown before the phone field (#405). */
export const PHONE_CODE = '+380';

/**
 * What to show after the fixed +380, also while it is typed, for a number typed, pasted,
 * autofilled or saved in any usual way: `+380501234567`, `380 50…`, `+38 (050) 123-45-67` and
 * `050 123 45 67` all become `50 123 45 67`. Another country's number and text stay as they are, for the API to refuse;
 * it is the API that decides what a valid phone is.
 */
export function nationalPhone(value: string): string {
  const text = value.trim();
  if (!/^\+?[\d\s().-]*$/.test(text)) return text;
  const digits = text.replaceAll(/\D/g, '');
  const withCode = digits.startsWith('380') && (text.startsWith('+') || digits.length >= 12);
  if (text.startsWith('+') && !withCode) return text;
  const national = (withCode ? digits.slice(3) : digits).replace(/^0/, '');
  // Grouped as far as it is typed; digits too many stay visible in the last group.
  return [national.slice(0, 2), national.slice(2, 5), national.slice(5, 7), national.slice(7)]
    .filter((group) => group !== '')
    .join(' ');
}

/** The value and the caret to put back after an edit. */
export interface PhoneEdit {
  readonly value: string;
  readonly caret: number;
}

/**
 * The field after an edit: grouped, with the caret still beside the same digit. The caret is
 * found by the digits after it, as a code or a leading 0 dropped from the start moves the rest.
 * `forward`: the Delete key, which must step over a space instead of stopping in front of it.
 */
export function formatPhoneEdit(typed: string, caret: number, forward = false): PhoneEdit {
  const value = nationalPhone(typed);
  let after = typed.slice(caret).replaceAll(/\D/g, '').length;
  let position = value.length;
  while (position > 0 && after > 0) {
    position -= 1;
    if (value[position] !== ' ') after -= 1;
  }
  if (!forward && value[position - 1] === ' ') position -= 1;
  return { value, caret: position };
}
