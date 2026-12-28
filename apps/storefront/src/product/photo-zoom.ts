/** How far the large view goes: 1 is the whole photo; at 4 a photo of 2400 px is at its sharpest. */
export const MAX_ZOOM = 4;

const STEPS = [1, 2, MAX_ZOOM] as const;

/** The next step from any zoom: a pinch can stop between two. */
export function zoomedIn(zoom: number): number {
  return STEPS.find((step) => step > zoom) ?? MAX_ZOOM;
}

export function zoomedOut(zoom: number): number {
  return STEPS.findLast((step) => step < zoom) ?? 1;
}

/** The zoom while two fingers move apart or together: `from` where they started. */
export function pinchedZoom(from: { zoom: number; distance: number }, distance: number): number {
  if (from.distance === 0) return from.zoom;
  return Math.min(MAX_ZOOM, Math.max(1, (from.zoom * distance) / from.distance));
}
