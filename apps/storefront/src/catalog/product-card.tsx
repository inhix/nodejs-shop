import type { ProductSummary } from '@shop/contracts';
import { Badge, Card, CardContent, formatMoney } from '@shop/ui';
import { ImageIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';

import { Link } from '../i18n/navigation';

/**
 * A product in the catalog grid, from the list's summary only. The image is a placeholder for
 * now: images are served from another origin (S3 or CloudFront), which the CSP does not allow.
 */
export function ProductCard({ product }: { product: ProductSummary }) {
  const t = useTranslations('Catalog.product');
  const locale = useLocale();
  return (
    <Card className="h-full pt-0 transition-shadow hover:shadow-md">
      <Link href={`/product/${product.slug}`} className="flex h-full flex-col gap-3">
        <div className="flex aspect-square items-center justify-center bg-muted text-muted-foreground">
          <ImageIcon aria-hidden className="size-10" />
        </div>
        <CardContent className="flex flex-1 flex-col gap-2">
          <h2 className="line-clamp-2 font-medium">{product.name}</h2>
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
