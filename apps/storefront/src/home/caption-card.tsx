import type { ProductSummary } from '@shop/contracts';
import { cn, formatMoney, perMetre, Photo } from '@shop/ui';
import { ImageIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';

import { nameLanguage } from '../catalog/name-language';
import { Link } from '../i18n/navigation';
import { SOLD_OUT_PHOTO, SoldOutBand } from '../product/sold-out';

/** About a sixth of the page on wide screens, 40% of a phone's width in its strip. */
const DRAWN_WIDTH = '(min-width: 1280px) 160px, (min-width: 768px) 16vw, 40vw';

/**
 * A product in the home page's "Новинки" (#353): a square image with the name and the price
 * under it, no frame, as in E1. The image's alt text is empty: the link reads the name.
 */
export function CaptionCard({
  product,
  eager = false,
}: {
  product: ProductSummary;
  /** Among the first ones of the page: its photo loads at once (`FIRST_PHOTOS`). */
  eager?: boolean;
}) {
  const t = useTranslations('Catalog.product');
  const locale = useLocale();
  return (
    // `relative` holds the hidden text: without it, the text of a card further along the phone's
    // strip lies beside the screen, and the whole page scrolls sideways.
    <Link href={`/product/${product.slug}`} className="group relative flex flex-col gap-2">
      <span className="relative flex aspect-square items-center justify-center overflow-hidden border bg-muted text-muted-foreground">
        {product.image === null ? (
          <ImageIcon aria-hidden className="size-8" />
        ) : (
          <Photo
            url={product.image.url}
            copies={product.image.copies}
            alt=""
            drawnWidth={DRAWN_WIDTH}
            eager={eager}
            {...(!product.inStock && { className: SOLD_OUT_PHOTO })}
          />
        )}
        {!product.inStock && <SoldOutBand />}
      </span>
      <span className="flex flex-col gap-0.5 text-sm leading-snug">
        <span
          lang={nameLanguage(product, locale)}
          className="font-semibold [overflow-wrap:anywhere] group-hover:underline"
        >
          {product.name}
        </span>
        <span className={cn('font-bold', !product.inStock && 'text-muted-foreground')}>
          {t('priceFrom', {
            price: `${formatMoney(product.priceFrom, locale)}${product.measure === 'length' ? perMetre(locale) : ''}`,
          })}
        </span>
        {!product.inStock && <span className="sr-only">{t('outOfStock')}</span>}
      </span>
    </Link>
  );
}
