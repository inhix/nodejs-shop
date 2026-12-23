// The full metadata: only it knows a number's type (mobile, landline, toll-free) (#232).
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import type { PhoneNumberType } from 'libphonenumber-js/max';

/**
 * Number types a customer's phone may have (#232, Q1): ones that receive Nova Poshta's pickup
 * SMS and the operator's call. VOIP is accepted because the metadata files at least one range
 * customers use (089) there, and turning a real customer away costs more than a VoIP number.
 * Landlines, toll-free, premium and every other type are refused.
 */
const ACCEPTED_TYPES: ReadonlySet<PhoneNumberType> = new Set(['MOBILE', 'VOIP']);

/**
 * A Ukrainian mobile number in E.164 (`+380…`), from whatever the customer typed: `050 123 45
 * 67`, `+38 (050) 123-45-67`, `0501234567`. Undefined when it is not a valid Ukrainian number
 * of an accepted type: Nova Poshta delivers in Ukraine and texts the recipient (#167, decision 1;
 * #232).
 */
export function ukrainianPhone(input: string): string | undefined {
  const parsed = parsePhoneNumberFromString(input, 'UA');
  if (parsed?.isValid() !== true || parsed.country !== 'UA') return undefined;
  const type = parsed.getType();
  if (type === undefined || !ACCEPTED_TYPES.has(type)) return undefined;
  return parsed.number;
}
