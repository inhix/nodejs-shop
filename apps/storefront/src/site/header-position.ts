/** Moves shorter than this keep the header as it is: a finger resting on the screen trembles. */
const MIN_MOVE_PX = 8;

export interface HeaderPosition {
  readonly hidden: boolean;
  /** How far the page was scrolled when the header last followed it. */
  readonly scrolled: number;
}

export const HEADER_SHOWN: HeaderPosition = { hidden: false, scrolled: 0 };

/**
 * Whether a phone's header hides (#735): on the way down it does, on the way up it comes back.
 * `end` is the furthest the page scrolls: iOS bounces past both ends, and coming back from there
 * is not the visitor's own move.
 */
export function nextPosition(
  position: HeaderPosition,
  scrolledTo: number,
  end: number,
): HeaderPosition {
  const scrolled = Math.max(0, Math.min(scrolledTo, end));
  if (scrolled === 0) return HEADER_SHOWN;
  const moved = scrolled - position.scrolled;
  if (Math.abs(moved) < MIN_MOVE_PX) return position;
  return { hidden: moved > 0, scrolled };
}
