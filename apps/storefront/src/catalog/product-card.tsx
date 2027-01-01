import type { ProductSummary } from '@shop/contracts';
import { cn, formatMoney, perMetre, Photo } from '@shop/ui';
import { ImageIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';

import { Link } from '../i18n/navigation';
import { OldPrice, SaleBadge } from '../product/sale-price';
import { SOLD_OUT_PHOTO, SoldOutBand } from '../product/sold-out';
import { cardDetails, MAX_CARD_SWATCHES } from '../fabric/fabric-text';
import { nameLanguage } from './name-language';

/**
 * How wide a card's image is drawn: 2 or 3 (md) columns of the screen; from `xl` the page is 1240 px
 * wide and grows no more (3 columns beside the filters, or 4).
 */
const DRAWN_WIDTH = '(min-width: 1280px) 290px, (min-width: 768px) 33vw, 50vw';

/**
 * A product in a grid (catalog, home), from the list's summary only, in E1 (#353): a square
 * image (fabric is shown as a swatch), the name and the price; a sold-out one is faded, with a band
 * that says so (#777). Without an image, a placeholder. The image's alt text is empty: the card's
 * link already reads the product's name.
 */
export function ProductCard({
  product,
  heading: Heading = 'h2',
  eager = false,
}: {
  product: ProductSummary;
  /** `h3` under a section's own heading, as on a product page (#383). */
  heading?: 'h2' | 'h3';
  /** Among the first ones of the page: its photo loads at once (`FIRST_PHOTOS`). */
  eager?: boolean;
}) {
  const t = useTranslations('Catalog.product');
  const tFabric = useTranslations('Fabric');
  const locale = useLocale();
  const details = cardDetails(product, {
    fibre: (fibre) => tFabric(`fibre.${fibre}`),
    width: (width) => tFabric('widthValue', { width }),
  });
  return (
    <Link
      href={`/product/${product.slug}`}
      className="group relative flex h-full flex-col border bg-card transition-shadow hover:shadow-md"
    >
      <span className="relative flex aspect-square items-center justify-center overflow-hidden bg-muted text-muted-foreground">
        {product.image === null ? (
          <ImageIcon aria-hidden className="size-10" />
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
        {product.sale !== null && <SaleBadge sale={product.sale} shape="hanging" />}
        {!product.inStock && <SoldOutBand />}
      </span>
      <span className="flex flex-1 flex-col gap-2 p-4 max-md:p-2.5">
        <Heading
          lang={nameLanguage(product, locale)}
          className="line-clamp-2 font-sans font-semibold group-hover:underline max-md:text-sm"
        >
          {product.name}
        </Heading>
        {details !== null && (
          // E1: "100% бавовна · 220 см" (#381).
          <span className="text-sm text-muted-foreground max-md:text-xs">{details}</span>
        )}
        {product.swatches.length > 0 && (
          <span className="flex items-center gap-1">
            {/* The colours' names are on the product page; the squares only show the range. */}
            {product.swatches.slice(0, MAX_CARD_SWATCHES).map((hex) => (
              <span
                key={hex}
                aria-hidden="true"
                style={{ backgroundColor: hex }}
                className="size-4 border border-border max-md:size-3.5"
              />
            ))}
            {product.swatches.length > MAX_CARD_SWATCHES && (
              <span className="text-xs text-muted-foreground">
                {tFabric('moreColors', { count: product.swatches.length - MAX_CARD_SWATCHES })}
              </span>
            )}
            <span className="sr-only">{tFabric('colors', { count: product.swatches.length })}</span>
          </span>
        )}
        <span
          className={cn(
            'mt-auto flex flex-wrap items-baseline gap-x-2 text-lg font-bold max-md:text-base',
            !product.inStock && 'text-muted-foreground',
          )}
        >
          {t('priceFrom', {
            price: `${formatMoney(product.priceFrom, locale)}${product.measure === 'length' ? perMetre(locale) : ''}`,
          })}
          {product.sale !== null && (
            <OldPrice
              sale={product.sale}
              measure={product.measure}
              locale={locale}
              className="text-sm"
            />
          )}
        </span>
        {!product.inStock && <span className="sr-only">{t('outOfStock')}</span>}
      </span>
    </Link>
  );
}
