'use client';
/* eslint-disable @next/next/no-img-element -- ready-made copies of fixed widths, as in `Photo` (ADR 0027) */

import type { ProductImage } from '@shop/contracts';
import { cn, photoSrcSet } from '@shop/ui';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { pinchedZoom } from './photo-zoom';

/** Across and down: pixels of the screen, or 0 to 1 of the photo. */
type Point = readonly [number, number];

interface ZoomablePhotoProps {
  image: ProductImage;
  alt: string;
  /** The scrolling area's name: the arrow keys move the photo in it. */
  label: string;
  zoom: number;
  onZoom: (zoom: number) => void;
}

/**
 * A whole photo that fills its parent, and scrolls in it once it is zoomed in: so a finger, the wheel
 * and the arrow keys all move it without code of ours. A click zooms in on the spot, or back out; two
 * fingers zoom too. The browser's own pinch is off here: it would enlarge the buttons with the photo,
 * and the page would stay enlarged after closing.
 */
export function ZoomablePhoto({ image, alt, label, zoom, onZoom }: ZoomablePhotoProps) {
  const area = useRef<HTMLDivElement>(null);
  const photo = useRef<HTMLDivElement>(null);
  /** The spot of the photo that has to stay where it is on the screen at the next zoom. */
  const anchor = useRef<{ spot: Point; at: Point } | null>(null);
  /** The spot in the middle of the area: what the buttons zoom in on. */
  const middleSpot = useRef<Point>([0.5, 0.5]);
  const zoomed = useRef(zoom);
  const change = useRef(onZoom);
  /** Width by height, once the browser knows it: how large the whole photo fits the area. */
  const [shape, setShape] = useState<number | null>(null);

  // Before the browser draws the new size, so that the photo does not jump.
  useLayoutEffect(() => {
    const [scroller, box] = [area.current, photo.current?.getBoundingClientRect()];
    const before = zoomed.current;
    zoomed.current = zoom;
    if (scroller === null || box === undefined || before === zoom) return;
    const { spot, at } = anchor.current ?? { spot: middleSpot.current, at: middleOf(scroller) };
    anchor.current = null;
    scroller.scrollLeft += box.left + spot[0] * box.width - at[0];
    scroller.scrollTop += box.top + spot[1] * box.height - at[1];
  }, [zoom]);

  useEffect(() => {
    change.current = onZoom;
  }, [onZoom]);

  // Not React's `onTouchMove`: it cannot stop the browser from scrolling with the two fingers.
  useEffect(() => {
    const scroller = area.current;
    if (scroller === null) return;
    let from: { zoom: number; distance: number } | null = null;
    const start = ({ touches }: TouchEvent) => {
      const fingers = twoFingers(touches);
      from = fingers && { zoom: zoomed.current, distance: fingers.distance };
    };
    const move = (event: TouchEvent) => {
      const fingers = twoFingers(event.touches);
      if (from === null || fingers === null) return;
      event.preventDefault();
      anchor.current = { spot: spotAt(photo.current, fingers.middle), at: fingers.middle };
      change.current(pinchedZoom(from, fingers.distance));
    };
    scroller.addEventListener('touchstart', start, { passive: true });
    scroller.addEventListener('touchend', start, { passive: true });
    scroller.addEventListener('touchmove', move, { passive: false });
    return () => {
      scroller.removeEventListener('touchstart', start);
      scroller.removeEventListener('touchend', start);
      scroller.removeEventListener('touchmove', move);
    };
  }, []);

  return (
    <div className="absolute inset-0 [container-type:size]">
      <div
        ref={area}
        role="group"
        aria-label={label}
        tabIndex={0}
        onScroll={({ currentTarget }) => {
          middleSpot.current = spotAt(photo.current, middleOf(currentTarget));
        }}
        className="size-full touch-pan-x touch-pan-y overflow-auto overscroll-contain focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
      >
        <div className="grid min-h-full w-max min-w-full place-items-center">
          <div
            ref={photo}
            onClick={({ clientX, clientY }) => {
              const at: Point = [clientX, clientY];
              anchor.current = { spot: spotAt(photo.current, at), at };
              onZoom(zoom === 1 ? 2 : 1);
            }}
            style={{
              width:
                shape === null
                  ? '100cqw'
                  : `calc(min(100cqw, 100cqh * ${String(shape)}) * ${String(zoom)})`,
            }}
            className={cn('relative', zoom === 1 ? 'cursor-zoom-in' : 'cursor-zoom-out')}
          >
            <img
              sizes="100vw"
              srcSet={photoSrcSet(image.copies)}
              src={image.url}
              alt={alt}
              onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => {
                if (naturalHeight > 0) setShape(naturalWidth / naturalHeight);
              }}
              // Until its shape is known, whole and no larger than the area.
              className={shape === null ? 'mx-auto max-h-[100cqh] max-w-full' : 'block w-full'}
            />
            {/* Drawn over the copy the page has already, as it arrives (#715). */}
            {shape !== null && image.large !== null && (
              <img src={image.large.url} alt="" className="absolute inset-0 size-full" />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

const within = (part: number) => Math.min(1, Math.max(0, part));

/** Which spot of the photo is at this point of the screen. */
function spotAt(photo: HTMLElement | null, [x, y]: Point): Point {
  const box = photo?.getBoundingClientRect();
  if (box === undefined || box.width === 0 || box.height === 0) return [0.5, 0.5];
  return [within((x - box.left) / box.width), within((y - box.top) / box.height)];
}

function middleOf(element: HTMLElement): Point {
  const box = element.getBoundingClientRect();
  return [box.left + box.width / 2, box.top + box.height / 2];
}

function twoFingers(touches: TouchList): { distance: number; middle: Point } | null {
  const [one, two] = [touches[0], touches[1]];
  if (one === undefined || two === undefined || touches.length !== 2) return null;
  return {
    distance: Math.hypot(one.clientX - two.clientX, one.clientY - two.clientY),
    middle: [(one.clientX + two.clientX) / 2, (one.clientY + two.clientY) / 2],
  };
}
