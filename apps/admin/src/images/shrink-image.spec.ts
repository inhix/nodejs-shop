import { describe, expect, it } from 'vitest';

import { textImageFit } from './shrink-image';

describe('the size of an image in a text (#636)', () => {
  it.each([
    ['a phone photo', [4000, 3000], [1200, 900]],
    ['one taken upright', [3024, 4032], [1200, 1600]],
    ['a small one, never enlarged', [640, 480], [640, 480]],
    ['a long screenshot', [1080, 10_000], [540, 5000]],
    ['a thin line', [6000, 2], [1200, 1]],
  ] as const)('%s', (_what, [width, height], [toWidth, toHeight]) => {
    expect(textImageFit(width, height)).toEqual({ width: toWidth, height: toHeight });
  });
});
