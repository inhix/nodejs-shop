import type { ProductSummary } from '@shop/contracts';
import { formatMoney, perMetre } from '@shop/ui';
import { ImageIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';

import { Link } from '../i18n/navigation';
import { ProductImage } from '../images/product-image';

/** How wide a card's image is drawn: the grids have 2, 3 (md) or 4 (xl) columns. */
const CARD_IMAGE_SIZES = '(min-width: 1280px) 25vw, (min-width: 768px) 33vw, 50vw';

/**
 * A product in a grid (catalog, home), from the list's summary only, in E1 (#353): a square
 * image (fabric is shown as a swatch), the name and the price; "Немає в наявності" as a note
 * when it is sold out. Without an image, a placeholder. The image's alt text is empty: the
 * card's link already reads the product's name.
 */
export function ProductCard({ product }: { product: ProductSummary }) {
  const t = useTranslations('Catalog.product');
  const locale = useLocale();
  return (
    <Link
      href={`/product/${product.slug}`}
      className="group flex h-full flex-col border bg-card transition-shadow hover:shadow-md"
    >
      <span className="relative flex aspect-square items-center justify-center overflow-hidden bg-muted text-muted-foreground">
        {product.image === null ? (
          <ImageIcon aria-hidden className="size-10" />
        ) : (
          <ProductImage src={product.image.url} alt="" sizes={CARD_IMAGE_SIZES} />
        )}
      </span>
      <span className="flex flex-1 flex-col gap-2 p-4 max-md:p-2.5">
        <h2 className="line-clamp-2 font-sans font-semibold group-hover:underline max-md:text-sm">
          {product.name}
        </h2>
        <span className="mt-auto text-lg font-bold max-md:text-base">
          {t('priceFrom', {
            price: `${formatMoney(product.priceFrom, locale)}${product.measure === 'length' ? perMetre(locale) : ''}`,
          })}
        </span>
        {!product.inStock && (
          <span className="text-sm text-muted-foreground">{t('outOfStock')}</span>
        )}
      </span>
    </Link>
  );
}
