import type { ProductImage } from '@shop/contracts';

export interface ProductImageInput {
  /** The product's image from the API, or null when it has none. */
  readonly image: ProductImage | null;
  /** The product's name: the alt text when staff gave the image none. */
  readonly name: string;
  /** Intrinsic size in CSS pixels; the browser reserves the box before the file loads. */
  readonly width: number;
  readonly height: number;
  /** `eager` only for the image above the fold (a product page's first image). */
  readonly loading?: 'lazy' | 'eager';
}

export type ProductImageAttributes =
  | {
      readonly kind: 'image';
      readonly src: string;
      readonly alt: string;
      readonly width: number;
      readonly height: number;
      readonly loading: 'lazy' | 'eager';
      readonly decoding: 'async';
    }
  | { readonly kind: 'placeholder'; readonly label: string; readonly aspectRatio: string };

/**
 * What `ProductImage` renders. The URL is the API's (`ASSETS_BASE_URL` + key), loaded as is:
 * no Next image optimizer, so the CSP's img-src allows the assets origin (ADR 0008, Amendments).
 */
export function productImageAttributes({
  image,
  name,
  width,
  height,
  loading = 'lazy',
}: ProductImageInput): ProductImageAttributes {
  if (image === null) {
    return {
      kind: 'placeholder',
      label: name,
      aspectRatio: `${String(width)} / ${String(height)}`,
    };
  }
  return {
    kind: 'image',
    src: image.url,
    alt: image.alt ?? name,
    width,
    height,
    loading,
    decoding: 'async',
  };
}
