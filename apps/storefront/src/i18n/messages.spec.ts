import { DEFAULT_LOCALE, LOCALES } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import { MESSAGES } from './messages';
import { routing } from './routing';

/** Every key path in a messages object, such as `Header.language`. */
function keyPaths(messages: object, prefix = ''): string[] {
  return Object.entries(messages as Record<string, unknown>).flatMap(([key, value]) =>
    typeof value === 'object' && value !== null
      ? keyPaths(value, `${prefix}${key}.`)
      : [`${prefix}${key}`],
  );
}

describe('locales and messages', () => {
  // The API builds links without a prefix for DEFAULT_LOCALE (#310): both must agree.
  it('routes exactly the locales the API supports, with the same default', () => {
    expect(routing.locales).toEqual(LOCALES);
    expect(routing.defaultLocale).toBe(DEFAULT_LOCALE);
  });

  // A key missing from en.json is a type error (messages.ts); this also catches extra keys.
  it('has the same keys in every language', async () => {
    const uk = keyPaths(await MESSAGES.uk());
    expect(uk.length).toBeGreaterThan(0);
    for (const locale of routing.locales) {
      expect(keyPaths(await MESSAGES[locale]()).sort()).toEqual([...uk].sort());
    }
  });
});
