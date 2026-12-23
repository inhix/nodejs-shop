import { cn } from '@shop/ui';

import { ProductImage } from './product-image';

/**
 * A category's small square photo beside its name (#392), so its alt text is empty; a plain
 * cream square when the category has none.
 */
export function CategoryImage({
  src,
  sizes,
  className,
}: {
  src: string | null;
  sizes: string;
  className: string;
}) {
  return (
    <span className={cn('relative shrink-0 overflow-hidden border bg-muted', className)}>
      {src !== null && <ProductImage src={src} alt="" sizes={sizes} />}
    </span>
  );
}
