import { describe, expect, it } from 'vitest';

import { showsCurrent } from './use-seen';

describe('showsCurrent (#577)', () => {
  it('is true once the form saved, or said that somebody else changed it', () => {
    expect(showsCurrent({ saved: true })).toBe(true);
    expect(showsCurrent({ problem: 'stale_version' })).toBe(true);
    expect(showsCurrent({ problem: 'stock_changed' })).toBe(true);
  });

  it('is false after an answer that tells nothing of a colleague’s change', () => {
    // `{}`: also a mistake in a field, and the question before a product goes on sale.
    for (const state of [{}, { problem: 'unavailable' }, { problem: 'generic' }]) {
      expect(showsCurrent(state)).toBe(false);
    }
  });
});
