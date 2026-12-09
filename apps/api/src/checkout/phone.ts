import { parsePhoneNumberFromString } from 'libphonenumber-js';

/**
 * A Ukrainian phone number in E.164 (`+380…`), from whatever the customer typed: `050 123 45
 * 67`, `+38 (050) 123-45-67`, `0501234567`. Undefined when it is not a valid Ukrainian number:
 * Nova Poshta delivers in Ukraine and needs one (#167, decision 1).
 */
export function ukrainianPhone(input: string): string | undefined {
  const parsed = parsePhoneNumberFromString(input, 'UA');
  if (parsed?.isValid() !== true || parsed.country !== 'UA') return undefined;
  return parsed.number;
}
