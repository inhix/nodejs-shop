import { cn } from '@shop/ui';
import Image from 'next/image';

interface ProductImageProps {
  /** The image's URL from the API: the media origin (ADR 0015), which pages allow (ADR 0027). */
  src: string;
  /** `''` when the image only decorates text that already names the product (a card). */
  alt: string;
  /** How wide the image is drawn, as for `<img sizes>`: lets a resizing loader pick a width. */
  sizes: string;
  /** The page's main image: fetched first instead of when it scrolls into view. */
  eager?: boolean;
  className?: string;
}

/**
 * A product photo filling its parent, which sets the frame (`relative` and an aspect ratio);
 * the photo is cropped to it (`object-cover`).
 *
 * Every product image goes through here, so resizing is one change (ADR 0027): until the
 * media origin can resize, the original is shown as stored (`unoptimized`). Next.js's own
 * optimizer is not used: it would need the media host at build time.
 */
export function ProductImage({ src, alt, sizes, eager = false, className }: ProductImageProps) {
  return (
    <Image
      src={src}
      alt={alt}
      fill
      sizes={sizes}
      unoptimized
      loading={eager ? 'eager' : 'lazy'}
      fetchPriority={eager ? 'high' : 'auto'}
      className={cn('object-cover', className)}
    />
  );
}
