import { cn } from '@shop/ui';

import { ProductImage } from './product-image';

/**
 * A small square photo beside the name of a category or product (#392, #395), so its alt text is
 * empty; a plain cream square when there is none.
 */
export function SmallImage({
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
