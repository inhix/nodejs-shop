import { describe, expect, it } from 'vitest';

import { OPTIONAL_LOCALES, saveLanguagesRequestSchema } from './languages.js';

describe('saveLanguagesRequestSchema (#729)', () => {
  const takes = (off: unknown) => saveLanguagesRequestSchema.safeParse({ version: 1, off }).success;

  it('turns off any language but Ukrainian, each once', () => {
    expect(takes([])).toBe(true);
    expect(takes([...OPTIONAL_LOCALES])).toBe(true);
    // The shop has to open in Ukrainian.
    expect(takes(['uk'])).toBe(false);
    expect(takes(['en', 'en'])).toBe(false);
    expect(takes(['de'])).toBe(false);
  });
});
