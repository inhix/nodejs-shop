import type { LineKind, Locale, VariantAttributes } from '@shop/contracts';

import { sampleName } from './sample-line.js';

/**
 * An order line's name in emails and on receipts: "Льон, синій", with what was chosen, the colour
 * first, because an order may hold several variants of one product (#433 R7).
 */
export function lineName(
  line: {
    readonly kind: LineKind;
    readonly name: string;
    readonly attributes: VariantAttributes;
  },
  locale: Locale,
): string {
  if (line.kind === 'sample') return sampleName(line.name, line.attributes, locale);
  const { color, ...others } = line.attributes;
  return [line.name, ...(color === undefined ? [] : [color]), ...Object.values(others)].join(', ');
}
