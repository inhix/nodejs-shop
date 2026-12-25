import { describe, expect, it, vi } from 'vitest';

import { focusAnswer } from './use-answer-focus';

/** A page part with these elements, by selector. */
function area(...selectors: string[]) {
  const focused: string[] = [];
  const found = (selector: string) => ({ focus: vi.fn(() => focused.push(selector)) });
  return {
    focused,
    querySelector: (selector: string) => (selectors.includes(selector) ? found(selector) : null),
  };
}
const REFUSED = '[aria-invalid="true"]';
const RESULT = '[data-answer]';

describe('where the focus goes after an answer (#477 V21)', () => {
  it('goes to a refused field, wherever it was', () => {
    for (const onNothing of [true, false]) {
      const page = area(REFUSED, RESULT);
      focusAnswer(page, onNothing);
      expect(page.focused).toEqual([REFUSED]);
    }
  });

  it('goes to the result when the button that had it is gone, and else stays', () => {
    const page = area(RESULT);
    focusAnswer(page, false);
    expect(page.focused).toEqual([]);
    focusAnswer(page, true);
    expect(page.focused).toEqual([RESULT]);
  });

  it('does nothing without a page', () => {
    expect(() => {
      focusAnswer(null, true);
    }).not.toThrow();
  });
});
