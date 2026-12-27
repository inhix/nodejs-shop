import { describe, expect, it } from 'vitest';

import { searchDescriptionFrom } from './search-texts.js';

describe('searchDescriptionFrom (#630)', () => {
  it('makes one line of paragraphs', () => {
    expect(searchDescriptionFrom(' Льон дихає.\n\nПідходить\tна літо. ')).toBe(
      'Льон дихає. Підходить на літо.',
    );
  });

  it('keeps 160 characters, never half of one', () => {
    expect(searchDescriptionFrom('🧵'.repeat(200))).toBe('🧵'.repeat(160));
  });
});
