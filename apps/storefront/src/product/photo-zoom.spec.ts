import { describe, expect, it } from 'vitest';

import { MAX_ZOOM, pinchedZoom, zoomedIn, zoomedOut } from './photo-zoom';

describe('the zoom of the large view (#715)', () => {
  it('goes in steps, from wherever a pinch left it, and stops at both ends', () => {
    expect([1, 1.5, 2, 3, MAX_ZOOM].map(zoomedIn)).toEqual([2, 2, 4, 4, 4]);
    expect([1, 1.5, 2, 3, MAX_ZOOM].map(zoomedOut)).toEqual([1, 1, 1, 2, 2]);
  });

  it('follows two fingers, between the whole photo and the most', () => {
    const from = { zoom: 2, distance: 100 };
    expect([50, 75, 100, 150, 900].map((distance) => pinchedZoom(from, distance))).toEqual([
      1, 1.5, 2, 3, 4,
    ]);
    expect(pinchedZoom({ zoom: 2, distance: 0 }, 50)).toBe(2);
  });
});
