'use client';

import type { ProductImage as Image, ProductVariant } from '@shop/contracts';
import { cn, DialogTrigger, Photo } from '@shop/ui';
import { ImageIcon, ZoomIn } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';

import { galleryImages } from './gallery-images';
import { PhotoViewer } from './photo-viewer';
import { selectVariant, VARIANT_PARAM } from './select-variant';

/**
 * How wide the main image is drawn: the screen, half of it from `md`, seven twelfths from `lg`, and
 * no more than that of the page's 1240 px.
 */
const MAIN_DRAWN_WIDTH =
  '(min-width: 1240px) 658px, (min-width: 1024px) 55vw, (min-width: 768px) 48vw, 100vw';

interface ProductGalleryProps {
  images: readonly Image[];
  variants: readonly Pick<ProductVariant, 'id' | 'inStock'>[];
  /** The alt text of an image that has none. */
  productName: string;
  /** The server's render: `null` until the browser reads `?variant=` (see the page). */
  requestedVariantId: string | null;
}

/**
 * The product's photos: one large in a 4:5 frame, with a row of thumbnails to switch it when
 * there are several (ADR 0027). The selected variant's own photos come first. A click on the large
 * one opens it whole, over the screen (#715).
 */
export function ProductGallery({
  images,
  variants,
  productName,
  requestedVariantId,
}: ProductGalleryProps) {
  const t = useTranslations('Product.gallery');
  const variant = selectVariant(variants, requestedVariantId);
  const ordered = galleryImages(images, variant.id);
  // An image is known by its URL (a unique key, ADR 0015). The choice belongs to one variant,
  // so picking another variant (a new order) shows that variant's first photo again.
  const [chosen, setChosen] = useState<{ variantId: string; url: string } | null>(null);
  const shownUrl = chosen?.variantId === variant.id ? chosen.url : ordered[0]?.url;
  const shown = ordered.find((image) => image.url === shownUrl) ?? ordered[0];

  const show = ({ url }: Image) => {
    setChosen({ variantId: variant.id, url });
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="relative flex aspect-square items-center justify-center overflow-hidden border bg-muted text-muted-foreground">
        {shown === undefined ? (
          <ImageIcon aria-hidden className="size-12" />
        ) : (
          <PhotoViewer images={ordered} shown={shown} onShow={show} productName={productName}>
            <DialogTrigger className="absolute inset-0 cursor-zoom-in focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset">
              <Photo
                url={shown.url}
                copies={shown.copies}
                alt={shown.alt ?? productName}
                drawnWidth={MAIN_DRAWN_WIDTH}
                eager
              />
              <span className="absolute right-2 bottom-2 flex size-10 items-center justify-center bg-background/90 text-foreground">
                <ZoomIn aria-hidden className="size-5" />
                <span className="sr-only">{t('enlarge')}</span>
              </span>
            </DialogTrigger>
          </PhotoViewer>
        )}
      </div>
      {ordered.length > 1 && (
        <ul aria-label={t('label')} className="flex flex-wrap gap-2">
          {ordered.map((image, index) => (
            <li key={image.url}>
              <button
                type="button"
                onClick={() => {
                  show(image);
                }}
                aria-pressed={image.url === shown?.url}
                aria-label={t('show', { index: index + 1, count: ordered.length })}
                className={cn(
                  'relative block aspect-square w-16 overflow-hidden border bg-muted ring-offset-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                  image.url === shown?.url
                    ? 'ring-2 ring-foreground'
                    : 'opacity-80 hover:opacity-100',
                )}
              >
                <Photo url={image.url} copies={image.copies} alt="" drawnWidth="64px" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * The gallery for the variant in `?variant=`, read in the browser so the page stays one cached
 * render (ISR). The page wraps it in `<Suspense>` with the default variant's gallery as the
 * server-rendered fallback, like the purchase panel.
 */
export function SelectedVariantGallery(props: Omit<ProductGalleryProps, 'requestedVariantId'>) {
  const requestedVariantId = useSearchParams().get(VARIANT_PARAM);
  return <ProductGallery {...props} requestedVariantId={requestedVariantId} />;
}
