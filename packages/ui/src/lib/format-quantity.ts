import type { Locale, Measure } from '@shop/contracts';
import { quantityValue } from '@shop/contracts';

const INTL_LOCALES: Record<Locale, string> = { uk: 'uk-UA', en: 'en-GB', ru: 'ru-UA' };
const METRE_SIGN: Record<Locale, string> = { uk: 'м', en: 'm', ru: 'м' };

/** A length of fabric in 10 cm steps as people read it: 13 → "1,3 м" (`uk`), "1.3 m" (`en`). */
export function formatLength(steps: number, locale: Locale): string {
  const metres = new Intl.NumberFormat(INTL_LOCALES[locale], { maximumFractionDigits: 1 }).format(
    quantityValue('length', steps).value,
  );
  return `${metres} ${METRE_SIGN[locale]}`;
}

/**
 * How much of a line, after its name (ADR 0032): "× 2" for pieces, "1,3 м" / "1.3 m" for fabric.
 * The API's emails read the same.
 */
export function formatQuantity(measure: Measure, quantity: number, locale: Locale): string {
  return measure === 'length' ? formatLength(quantity, locale) : `× ${String(quantity)}`;
}

/** The unit after a price per metre: "/м", "/m". */
export function perMetre(locale: Locale): string {
  return `/${METRE_SIGN[locale]}`;
}
