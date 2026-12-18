import { cn } from '@shop/ui';
import { ImageOff } from 'lucide-react';

import { productImageAttributes } from './product-image-attributes';
import type { ProductImageInput } from './product-image-attributes';

export type ProductImageProps = ProductImageInput & { readonly className?: string };

/** A product's image, or a neutral placeholder of the same size when it has none. */
export function ProductImage({ className, ...input }: ProductImageProps) {
  const attributes = productImageAttributes(input);
  if (attributes.kind === 'placeholder') {
    return (
      <div
        role="img"
        aria-label={attributes.label}
        style={{ aspectRatio: attributes.aspectRatio }}
        className={cn(
          'flex w-full items-center justify-center bg-muted text-muted-foreground',
          className,
        )}
      >
        <ImageOff aria-hidden className="size-8" />
      </div>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element -- the API's URL as is, no optimizer (ADR 0008, Amendments)
    <img
      src={attributes.src}
      alt={attributes.alt}
      width={attributes.width}
      height={attributes.height}
      loading={attributes.loading}
      decoding={attributes.decoding}
      className={cn('h-auto w-full object-cover', className)}
    />
  );
}
