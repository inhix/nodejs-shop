import { useTranslations } from 'next-intl';

/** Faded, but in its own colours: people ask for an email when a fabric in this very shade is back. */
export const SOLD_OUT_PHOTO = 'opacity-45';

/**
 * "Немає в наявності" across the bottom of a sold-out product's photo (#777). Only for the eyes:
 * in the link the name comes first, so the card says it to screen readers after the price.
 */
export function SoldOutBand() {
  const t = useTranslations('Catalog.product');
  return (
    <span
      aria-hidden="true"
      className="absolute inset-x-0 bottom-0 bg-foreground px-2 py-2 text-center text-sm font-semibold text-background max-md:py-1.5 max-md:text-xs"
    >
      {t('outOfStock')}
    </span>
  );
}
