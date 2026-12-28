'use client';

import type { ProductImage } from '@shop/contracts';
import { Button, Dialog, DialogContent, DialogTitle } from '@shop/ui';
import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';

import { MAX_ZOOM, zoomedIn, zoomedOut } from './photo-zoom';
import { ZoomablePhoto } from './zoomable-photo';

interface PhotoViewerProps {
  /** At least one. */
  images: readonly ProductImage[];
  /** The one the page shows; the arrows here change it there too. */
  shown: ProductImage;
  onShow: (image: ProductImage) => void;
  productName: string;
  /** What opens the view: a `DialogTrigger`. */
  children: ReactNode;
}

/** The product's photos over the whole screen, uncropped, to look at the weave (#715). */
export function PhotoViewer({ images, shown, onShow, productName, children }: PhotoViewerProps) {
  const t = useTranslations('Product.gallery');
  const [zoom, setZoom] = useState(1);
  const index = images.indexOf(shown);

  function show(step: 1 | -1) {
    const next = images[(index + step + images.length) % images.length];
    if (next === undefined) return;
    setZoom(1);
    onShow(next);
  }

  /** While the whole photo is seen, there is nothing to move: the arrows turn to the next one. */
  function onKeyDown({ key }: KeyboardEvent) {
    if (zoom !== 1 || images.length < 2) return;
    if (key === 'ArrowRight') show(1);
    if (key === 'ArrowLeft') show(-1);
  }

  return (
    <Dialog
      onOpenChange={() => {
        setZoom(1);
      }}
    >
      {children}
      <DialogContent
        closeLabel={t('close')}
        aria-describedby={undefined}
        onKeyDown={onKeyDown}
        className="top-0 left-0 flex h-dvh max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-none p-0 ring-0 sm:max-w-none"
      >
        <DialogTitle className="truncate py-3 pr-12 pl-4">{productName}</DialogTitle>
        <div className="relative min-h-0 flex-1 bg-muted">
          <ZoomablePhoto
            key={shown.url}
            image={shown}
            alt={shown.alt ?? productName}
            label={t('area')}
            zoom={zoom}
            onZoom={setZoom}
          />
        </div>
        <div className="flex items-center justify-center gap-6 p-2">
          {images.length > 1 && (
            <div className="flex items-center gap-1">
              <Tool
                label={t('previous')}
                onClick={() => {
                  show(-1);
                }}
              >
                <ChevronLeft aria-hidden />
              </Tool>
              <p aria-live="polite" className="min-w-14 text-center tabular-nums">
                {t('position', { index: index + 1, count: images.length })}
              </p>
              <Tool
                label={t('next')}
                onClick={() => {
                  show(1);
                }}
              >
                <ChevronRight aria-hidden />
              </Tool>
            </div>
          )}
          <div className="flex items-center gap-1">
            <Tool
              label={t('zoomOut')}
              off={zoom === 1}
              onClick={() => {
                setZoom(zoomedOut);
              }}
            >
              <ZoomOut aria-hidden />
            </Tool>
            <Tool
              label={t('zoomIn')}
              off={zoom === MAX_ZOOM}
              onClick={() => {
                setZoom(zoomedIn);
              }}
            >
              <ZoomIn aria-hidden />
            </Tool>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

interface ToolProps {
  label: string;
  /** Nothing more to do. Not `disabled`: that would take the focus away from it. */
  off?: boolean;
  onClick: () => void;
  children: ReactNode;
}

function Tool({ label, off = false, onClick, children }: ToolProps) {
  return (
    <Button
      variant="ghost"
      aria-label={label}
      aria-disabled={off}
      onClick={off ? undefined : onClick}
      className="size-11 aria-disabled:opacity-50 [&_svg]:size-5"
    >
      {children}
    </Button>
  );
}
