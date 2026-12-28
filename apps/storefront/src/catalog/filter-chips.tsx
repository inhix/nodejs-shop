import type { Locale } from '@shop/contracts';
import { X } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';

import { Link } from '../i18n/navigation';
import type { CatalogFilters, FilterChip } from './catalog-params';
import { clearAllParams, filterChips } from './catalog-params';
import { useOptionLabel } from './filter-options';
import { INTL_LOCALES } from '../i18n/intl-locales';
import { siteLocale } from '../i18n/site-locale';

/** Whole hryvnias as the customer typed them: "1 000 ₴", no kopiykas. */
function hryvnias(amount: number, locale: Locale): string {
  return new Intl.NumberFormat(INTL_LOCALES[locale], {
    style: 'currency',
    currency: 'UAH',
    currencyDisplay: 'narrowSymbol',
    maximumFractionDigits: 0,
  }).format(amount);
}

/**
 * The active filters as chips above the results (#355, decision 6): each is a link that removes
 * it, and "Скинути все" removes them all when there are two or more. Below 768 px they scroll
 * sideways in one row.
 */
export function FilterChips({ path, filters }: { path: string; filters: CatalogFilters }) {
  const t = useTranslations('Catalog.chips');
  const optionLabel = useOptionLabel();
  const locale: Locale = siteLocale(useLocale());
  const chips = filterChips(filters);
  if (chips.length === 0) return null;

  const label = (chip: FilterChip): string => {
    switch (chip.kind) {
      case 'q':
        return t('q', { q: chip.q });
      case 'inStock':
        return t('inStock');
      case 'option':
        return optionLabel(chip.group, chip.value);
      case 'price':
        if (chip.min !== undefined && chip.max !== undefined) {
          return t('priceRange', {
            // "50–200 ₴" in Ukrainian and Russian, where the sign follows; "₴50–₴200" in English.
            min:
              locale === 'en'
                ? hryvnias(chip.min, locale)
                : new Intl.NumberFormat(INTL_LOCALES[locale]).format(chip.min),
            max: hryvnias(chip.max, locale),
          });
        }
        return chip.min !== undefined
          ? t('priceFrom', { min: hryvnias(chip.min, locale) })
          : t('priceTo', { max: hryvnias(chip.max ?? 0, locale) });
    }
  };

  return (
    <ul
      aria-label={t('label')}
      className="flex flex-wrap items-center gap-2 max-md:flex-nowrap max-md:overflow-x-auto max-md:pb-1"
    >
      {chips.map((chip) => (
        <li
          key={chip.kind === 'option' ? `${chip.group}-${chip.value}` : chip.kind}
          className="shrink-0"
        >
          <Link
            href={{ pathname: path, query: chip.remove }}
            // The list changes where the customer is looking (#381): no jump to the top.
            scroll={false}
            // The name starts with the visible text (WCAG 2.5.3), then says what the link does.
            aria-label={`${label(chip)}, ${t('remove')}`}
            className="inline-flex h-9 items-center gap-2 bg-secondary px-3 text-sm font-semibold hover:bg-[color-mix(in_oklch,var(--secondary),var(--foreground)_8%)]"
          >
            {label(chip)}
            <X aria-hidden="true" className="size-3.5" />
          </Link>
        </li>
      ))}
      {chips.length > 1 && (
        <li className="shrink-0">
          <Link
            href={{ pathname: path, query: clearAllParams(filters) }}
            scroll={false}
            className="text-sm underline underline-offset-4"
          >
            {t('clearAll')}
          </Link>
        </li>
      )}
    </ul>
  );
}
