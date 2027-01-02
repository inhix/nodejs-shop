import type { Locale, Measure } from '@shop/contracts';
import { quantityValue } from '@shop/contracts';

/** Russian as it is written in Ukraine: the same dates, and "₴" for the hryvnia. */
const INTL_LOCALES: Readonly<Record<Locale, string>> = { uk: 'uk-UA', en: 'en-GB', ru: 'ru-UA' };
const METRE_SIGN: Readonly<Record<Locale, string>> = { uk: 'м', en: 'm', ru: 'м' };
const HELLO: Readonly<Record<Locale, string>> = {
  uk: 'Вітаємо',
  en: 'Hello',
  ru: 'Здравствуйте',
};

/** An email's parts, rendered by a template (ADR 0023): every email has a text part. */
export interface RenderedEmail {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

/** Text in HTML: escaped, so customer data (names, addresses) can never become markup. */
export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** The first line; without a name when the address is unconfirmed (#476 U4). */
export function greeting(locale: Locale, name: string | null): string {
  const hello = HELLO[locale];
  return name === null ? `${hello}!` : `${hello}, ${name}!`;
}

/** Kopiykas as the locale writes money, e.g. "1 234,50 ₴" (`uk`). Display only. */
export function formatMoney(amount: number, currency: string, locale: Locale): string {
  return new Intl.NumberFormat(INTL_LOCALES[locale], {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
    // Russian would write 1234,50 without the space Ukrainian has.
    useGrouping: 'always',
  }).format(amount / 100);
}

/** A moment in Kyiv time, e.g. "16.12.2026, 14:30". */
export function formatKyivTime(iso: string, locale: Locale): string {
  return new Intl.DateTimeFormat(INTL_LOCALES[locale], {
    timeZone: 'Europe/Kyiv',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(iso));
}

/**
 * The HTML frame of emails to the shop's own staff: plain, readable in any client. Customers' have the
 * shop's design (`layout.ts`). `body` is trusted HTML.
 */
export function htmlLayout(locale: Locale, title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="${locale}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(title)}</title></head>
<body style="font-family: Arial, sans-serif; color: #1a1a1a; max-width: 600px; margin: 0 auto; padding: 16px;">
${body}
</body>
</html>`;
}

/**
 * How much of a line, after its name: "× 2" for pieces, "1,3 м" / "1.3 m" for fabric (ADR 0032).
 */
export function formatLineQuantity(measure: Measure, quantity: number, locale: Locale): string {
  const { value, unit } = quantityValue(measure, quantity);
  if (unit === 'piece') return `× ${String(value)}`;
  const metres = new Intl.NumberFormat(INTL_LOCALES[locale], {
    maximumFractionDigits: 1,
  }).format(value);
  return `${metres} ${METRE_SIGN[locale]}`;
}
