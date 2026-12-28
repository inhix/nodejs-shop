import { describe, expect, it } from 'vitest';

import { HEADER_SHOWN, nextPosition } from './header-position';

/** Follows the page through these scroll positions, on a page that scrolls to 1000. */
const after = (...scrolls: number[]) =>
  scrolls.reduce((position, scrolled) => nextPosition(position, scrolled, 1000), HEADER_SHOWN)
    .hidden;

describe("a phone's header while the page scrolls (#735)", () => {
  it('hides on the way down and comes back on the way up', () => {
    expect(after(300)).toBe(true);
    expect(after(300, 280)).toBe(false);
    expect(after(300, 280, 400)).toBe(true);
  });

  it('is there at the top, however little the page moved', () => {
    expect(after(300, 0)).toBe(false);
    expect(after(9, 4, 0)).toBe(false);
  });

  it('ignores a trembling finger, but not a slow scroll', () => {
    expect(after(300, 295, 300, 294)).toBe(true);
    expect(after(300, 297, 294, 291)).toBe(false);
    expect(after(3, 6, 9)).toBe(true);
  });

  it('does not take a bounce at the ends for a scroll', () => {
    expect(after(1000, 1060, 1010)).toBe(true);
    expect(after(-40, -5)).toBe(false);
  });
});
