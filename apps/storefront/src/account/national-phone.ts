/** The only country code the shop accepts (#232), shown before the phone field (#405). */
export const PHONE_CODE = '+380';

/** Digits of a Ukrainian number after the code. */
const NATIONAL_LENGTH = 9;

/**
 * What to show after the fixed +380 for a number typed, pasted, autofilled or saved in any usual
 * way: `+380501234567`, `380 50…`, `+38 (050) 123-45-67` and `050 123 45 67` all become
 * `50 123 45 67`. Another country's number and text stay as they are, for the API to refuse;
 * it is the API that decides what a valid phone is.
 */
export function nationalPhone(value: string): string {
  const text = value.trim();
  if (!/^\+?[\d\s().-]*$/.test(text)) return text;
  const digits = text.replaceAll(/\D/g, '');
  const withCode = digits.startsWith('380') && (text.startsWith('+') || digits.length >= 12);
  if (text.startsWith('+') && !withCode) return text;
  const national = (withCode ? digits.slice(3) : digits).replace(/^0/, '');
  if (national.length !== NATIONAL_LENGTH) return national;
  return national.replace(/^(\d{2})(\d{3})(\d{2})(\d{2})$/, '$1 $2 $3 $4');
}

/** Whether the value is a whole number that repeats the code or has the leading 0. */
export function repeatsCode(value: string): boolean {
  return (
    /^\s*\+?\s*(380|38\D*0|0)/.test(value) && /^\d{2} \d{3} \d{2} \d{2}$/.test(nationalPhone(value))
  );
}
