import type { Locale, VariantAttributes } from '@shop/contracts';

const SAMPLE: Readonly<Record<Locale, string>> = { uk: 'Зразок', en: 'Sample', ru: 'Образец' };

/**
 * A sample line's name in emails and on receipts (ADR 0034): "Зразок: Льон, синій". The colour
 * is there because an order may have samples of several colours of one fabric.
 */
export function sampleName(name: string, attributes: VariantAttributes, locale: Locale): string {
  const colour = attributes.color;
  return `${SAMPLE[locale]}: ${name}${colour === undefined ? '' : `, ${colour}`}`;
}

/**
 * A sample's item code on receipts: its price and unit differ from the fabric's under its SKU. A
 * SKU cannot contain `/`, so no product has this code (#425 N12).
 */
export function sampleCode(sku: string): string {
  return `${sku}/SAMPLE`;
}
