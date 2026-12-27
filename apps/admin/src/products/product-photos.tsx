'use client';

import type { DraggableSyntheticListeners } from '@dnd-kit/core';
import type { AdminProduct, AdminProductImage } from '@shop/contracts';
import { Alert, AlertDescription, Button } from '@shop/ui';
import { useTranslations } from 'next-intl';
import { startTransition, useActionState, useOptimistic, useState } from 'react';

import { SmallImage } from '../images/small-image';
import { MOVES, pressOf, withDrop } from '../staff/list-order';
import { HELD, SortableItem, SortableList } from '../staff/sortable-list';
import { PanelBox } from './panel-box';
import { movePhoto } from './photo-actions';
import { PhotoDelete, PhotoForm } from './photo-forms';
import { variantName } from './photo-state';
import type { PhotoOrderState } from './photo-state';
import { PhotoUpload } from './photo-upload';

const PANELS = ['edit', 'delete'] as const;
type Panel = (typeof PANELS)[number];

/** The photos in the order customers see them, and the forms to change them (#466). */
export function ProductPhotos({ product }: { product: AdminProduct }) {
  const t = useTranslations('ProductPhotos');
  const [state, run, pending] = useActionState(movePhoto, {});
  const [photos, showDrop] = useOptimistic(product.images, withDrop<AdminProductImage>);
  const [open, setOpen] = useState<{ readonly id: string; readonly panel: Panel } | null>(null);
  const move = (press: string, before?: () => void) => {
    const form = new FormData();
    form.set('productId', product.id);
    form.set('move', press);
    startTransition(() => {
      before?.();
      run(form);
    });
  };
  return (
    <section aria-labelledby="product-photos" className="flex flex-col gap-3 text-sm">
      <h2 id="product-photos" className="text-lg font-semibold">
        {t('title')}
      </h2>
      <p className="max-w-xl text-muted-foreground">{t(photos.length === 0 ? 'none' : 'about')}</p>
      {/* Always there, so a screen reader hears the result when it appears. */}
      <div aria-live="polite" className="empty:hidden">
        <OrderResult state={state} />
      </div>
      {photos.length > 0 && (
        <SortableList
          id="photos"
          ids={photos.map(({ id }) => id)}
          onDrop={(id, beforeId) => {
            move(pressOf({ id, beforeId }), () => {
              showDrop({ id, beforeId });
            });
          }}
        >
          <ul aria-label={t('title')} className="divide-y border-y border-t-foreground">
            {photos.map((photo, index) => {
              const panel = open?.id === photo.id ? open.panel : null;
              return (
                <SortableItem
                  key={photo.id}
                  id={photo.id}
                  disabled={pending || photos.length === 1}
                  className="py-3"
                >
                  {(handle) => (
                    <>
                      <PhotoRow
                        photo={photo}
                        variants={product.variants}
                        place={index + 1}
                        count={photos.length}
                        pending={pending}
                        panel={panel}
                        handle={handle}
                        onMove={move}
                        onOpen={(next) => {
                          setOpen(next === null ? null : { id: photo.id, panel: next });
                        }}
                      />
                      {panel !== null && (
                        <PanelBox>
                          {panel === 'edit' ? (
                            <PhotoForm photo={photo} variants={product.variants} />
                          ) : (
                            <PhotoDelete photo={photo} />
                          )}
                        </PanelBox>
                      )}
                    </>
                  )}
                </SortableItem>
              );
            })}
          </ul>
        </SortableList>
      )}
      <PhotoUpload productId={product.id} />
    </section>
  );
}

interface PhotoRowProps {
  photo: AdminProductImage;
  variants: AdminProduct['variants'];
  /** From 1. */
  place: number;
  count: number;
  pending: boolean;
  panel: Panel | null;
  /** What makes the row the part that is held to drag. */
  handle: DraggableSyntheticListeners;
  onMove: (press: string) => void;
  onOpen: (panel: Panel | null) => void;
}

function PhotoRow({
  photo,
  variants,
  place,
  count,
  pending,
  panel,
  handle,
  onMove,
  onOpen,
}: PhotoRowProps) {
  const t = useTranslations('ProductPhotos');
  const atEdge = { up: place === 1, down: place === count };
  const variant = variants.find(({ id }) => id === photo.variantId);
  return (
    <div className={`flex items-start gap-3 pb-1 ${HELD}`} {...handle}>
      <SmallImage url={photo.url} copies={photo.copies} drawnWidth="96px" className="size-24" />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div>
          <div className="font-medium">
            {t(place === 1 ? 'first' : 'photo', { place })}
            {variant !== undefined && ` · ${variantName(variant)}`}
          </div>
          <div className="break-words text-muted-foreground">{photo.alt?.uk ?? t('noAlt')}</div>
        </div>
        <div className="flex flex-wrap gap-2">
          {/* An only photo has nowhere to go. */}
          {count > 1 &&
            MOVES.map((move) => (
              <Button
                key={move}
                type="button"
                variant="outline"
                // Not `disabled`: that would drop the keyboard's place when a photo reaches the edge.
                aria-disabled={atEdge[move] || pending}
                aria-label={t(`${move}Name`, { place })}
                className="aria-disabled:opacity-50"
                onClick={() => {
                  if (!atEdge[move] && !pending) onMove(`${move}:${photo.id}`);
                }}
              >
                {t(move)}
              </Button>
            ))}
          {PANELS.map((option) => (
            <Button
              key={option}
              type="button"
              variant="outline"
              aria-expanded={panel === option}
              aria-label={t(`${option}Name`, { place })}
              onClick={() => {
                onOpen(panel === option ? null : option);
              }}
            >
              {t(option)}
            </Button>
          ))}
        </div>
      </div>
    </div>
  );
}

function OrderResult({ state: { problem, moved, edge } }: { state: PhotoOrderState }) {
  const t = useTranslations('ProductPhotos');
  if (problem !== undefined) {
    return (
      <Alert role="note" variant="destructive">
        <AlertDescription>{t(`problems.${problem}`)}</AlertDescription>
      </Alert>
    );
  }
  if (moved === undefined && edge === undefined) return null;
  return (
    <Alert role="note">
      <AlertDescription>
        {moved === undefined ? t('edge') : t('moved', { ...moved })}
      </AlertDescription>
    </Alert>
  );
}
