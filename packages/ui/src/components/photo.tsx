import type { PhotoCopy } from '@shop/contracts';
import * as React from 'react';

import { cn } from '../lib/utils.js';

/** The `srcset` of a photo: every copy with its width; none until the worker has made them. */
export function photoSrcSet(copies: readonly PhotoCopy[]): string | undefined {
  if (copies.length === 0) return undefined;
  return copies.map(({ url, width }) => `${url} ${String(width)}w`).join(', ');
}

/**
 * A photo filling its parent, which sets the frame (`relative` and a size); it is cropped to the
 * frame. The browser loads the smallest copy that is sharp there (ADR 0027), or the original when
 * there are none.
 *
 * Not `next/image`: it asks for widths of its own choosing, and ours are files with fixed ones.
 */
export function Photo({
  url,
  copies,
  drawnWidth,
  alt,
  eager = false,
  className,
}: {
  url: string;
  copies: readonly PhotoCopy[];
  /** How wide the photo is drawn, as for `<img sizes>`: what the browser picks a copy by. */
  drawnWidth: string;
  /** `''` when the photo only decorates text that already names what it shows. */
  alt: string;
  /** The page's main photo: fetched first instead of when it scrolls into view. */
  eager?: boolean;
  className?: string;
}) {
  return (
    <img
      // Before `src`: Safari starts loading as soon as `src` is set.
      sizes={drawnWidth}
      srcSet={photoSrcSet(copies)}
      loading={eager ? 'eager' : 'lazy'}
      fetchPriority={eager ? 'high' : 'auto'}
      decoding="async"
      src={url}
      alt={alt}
      className={cn('absolute inset-0 size-full object-cover', className)}
    />
  );
}
