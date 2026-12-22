import type { ProductSummary } from '@shop/contracts';
import { Badge, Card, CardContent, formatMoney } from '@shop/ui';
import { ImageIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';

import { Link } from '../i18n/navigation';
import { ProductImage } from '../images/product-image';

/** How wide a card's image is drawn: the grid has 2, 3 (lg) or 4 (xl) columns. */
const CARD_IMAGE_SIZES = '(min-width: 1280px) 25vw, (min-width: 1024px) 33vw, 50vw';

/**
 * A product in the catalog grid, from the list's summary only. Its first image fills a 4:5
 * frame (ADR 0027); without one, a placeholder. The image's alt text is empty: the card's link
 * already reads the product's name.
 */
export function ProductCard({ product }: { product: ProductSummary }) {
  const t = useTranslations('Catalog.product');
  const locale = useLocale();
  return (
    <Card className="h-full pt-0 transition-shadow hover:shadow-md">
      <Link href={`/product/${product.slug}`} className="flex h-full flex-col gap-3">
        <div className="relative flex aspect-[4/5] items-center justify-center overflow-hidden bg-muted text-muted-foreground">
          {product.image === null ? (
            <ImageIcon aria-hidden className="size-10" />
          ) : (
            <ProductImage src={product.image.url} alt="" sizes={CARD_IMAGE_SIZES} />
          )}
        </div>
        <CardContent className="flex flex-1 flex-col gap-2">
          <h2 className="line-clamp-2 font-sans font-semibold">{product.name}</h2>
          <p className="mt-auto text-base font-semibold">
            {t('priceFrom', { price: formatMoney(product.priceFrom, locale) })}
          </p>
          <Badge variant={product.inStock ? 'secondary' : 'outline'}>
            {product.inStock ? t('inStock') : t('outOfStock')}
          </Badge>
        </CardContent>
      </Link>
    </Card>
  );
}
