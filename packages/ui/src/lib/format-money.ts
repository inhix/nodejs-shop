import type { Locale, Money } from '@shop/contracts';

/**
 * The formatting locale per UI language. English uses British conventions (day before month,
 * as in Ukraine, once dates are formatted too); the currency shows as the ₴ sign in both.
 */
const INTL_LOCALES: Record<Locale, string> = { uk: 'uk-UA', en: 'en-GB', ru: 'ru-UA' };

/**
 * Formats money from the API for display: `{ amount: 12550, currency: 'UAH' }` is
 * "125,50 ₴" in `uk` and "₴125.50" in `en`.
 *
 * `amount` is in minor units (kopiykas). It is turned into an exact decimal string, which
 * `Intl.NumberFormat` formats without converting to a float, so no amount is ever rounded.
 * Throws a `RangeError` on an amount that is not a safe integer, or an invalid currency code.
 */
export function formatMoney(money: Money, locale: Locale): string {
  assertMinorUnits(money.amount);
  const format = new Intl.NumberFormat(INTL_LOCALES[locale], {
    style: 'currency',
    currency: money.currency,
    currencyDisplay: 'narrowSymbol',
    // Russian would write 1234,50 without the space Ukrainian has.
    useGrouping: 'always',
  });
  // Minor units per major unit for this currency: 2 for UAH, 0 for JPY.
  const digits = format.resolvedOptions().maximumFractionDigits ?? 0;
  return format.format(toDecimalString(money.amount, digits));
}

/**
 * Money as a plain decimal string in major units, for machine-readable output such as
 * schema.org prices: `{ amount: 12550, currency: 'UAH' }` is "125.50". Built from the integer
 * digits, never through a float. Throws a `RangeError` like `formatMoney`.
 */
export function moneyToDecimal(money: Money): `${number}` {
  assertMinorUnits(money.amount);
  const digits =
    new Intl.NumberFormat('en', { style: 'currency', currency: money.currency }).resolvedOptions()
      .maximumFractionDigits ?? 0;
  return toDecimalString(money.amount, digits);
}

function assertMinorUnits(amount: number): void {
  if (!Number.isSafeInteger(amount)) {
    throw new RangeError(`Money amount must be an integer in minor units, got ${String(amount)}`);
  }
}

/** `toDecimalString(-1205, 2)` is "-12.05". */
function toDecimalString(amount: number, digits: number): `${number}` {
  const sign = amount < 0 ? '-' : '';
  const units = String(Math.abs(amount)).padStart(digits + 1, '0');
  const whole = units.slice(0, units.length - digits);
  const fraction = units.slice(units.length - digits);
  return `${sign}${whole}${digits > 0 ? `.${fraction}` : ''}` as `${number}`;
}
