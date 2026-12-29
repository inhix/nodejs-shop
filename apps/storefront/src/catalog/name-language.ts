import { DEFAULT_LOCALE } from '@shop/contracts';
import type { Locale, ProductSummary } from '@shop/contracts';

/**
 * The `lang` of a product's name (#773): Ukrainian where it has no translation, so that screen readers
 * pronounce it right; `undefined` where it is in the page's own language.
 */
export function nameLanguage(
  { languages }: Pick<ProductSummary, 'languages'>,
  locale: Locale,
): Locale | undefined {
  return languages.includes(locale) ? undefined : DEFAULT_LOCALE;
}
