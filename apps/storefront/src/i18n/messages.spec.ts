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

/** Every message by its key path. */
function texts(messages: object, prefix = ''): Record<string, string> {
  return Object.fromEntries(
    Object.entries(messages as Record<string, unknown>).flatMap(([key, value]) =>
      typeof value === 'object' && value !== null
        ? Object.entries(texts(value, `${prefix}${key}.`))
        : [[`${prefix}${key}`, String(value)]],
    ),
  );
}

/** The names of the values (`{time}`, `{count, plural, …}`) and tags (`<link>`) in each message. */
function placeholders(messages: object, prefix = ''): Record<string, string[]> {
  return Object.fromEntries(
    Object.entries(messages as Record<string, unknown>).flatMap(([key, value]) => {
      if (typeof value === 'object' && value !== null) {
        return Object.entries(placeholders(value, `${prefix}${key}.`));
      }
      const names = [...String(value).matchAll(/\{(\w+)(?=[,}])|<(\w+)>/g)].map(
        ([, name, tag]) => name ?? tag ?? '',
      );
      return [[`${prefix}${key}`, [...new Set(names)].sort()]];
    }),
  );
}

describe('locales and messages', () => {
  // The API builds links without a prefix for DEFAULT_LOCALE (#310): both must agree.
  it('routes exactly the locales the API supports, with the same default', () => {
    expect(routing.locales).toEqual(LOCALES);
    expect(routing.defaultLocale).toBe(DEFAULT_LOCALE);
  });

  // A key missing from a translation is a type error (messages.ts); this also catches extra keys.
  it('has the same keys in every language', async () => {
    const uk = keyPaths(await MESSAGES.uk());
    expect(uk.length).toBeGreaterThan(0);
    for (const locale of routing.locales) {
      expect(keyPaths(await MESSAGES[locale]()).sort()).toEqual([...uk].sort());
    }
  });

  // A lost placeholder hides a number, a price or a link from one language's readers.
  it('has the same placeholders and tags in every language', async () => {
    const uk = placeholders(await MESSAGES.uk());
    expect(uk['Order.payBefore']).toEqual(['time']);
    for (const locale of routing.locales) {
      expect(placeholders(await MESSAGES[locale]())).toEqual(uk);
    }
  });

  // Russian and Ukrainian look alike: a sentence left in Ukrainian is easily missed (#729).
  it('has no Ukrainian left in Russian, but for a city to type', async () => {
    const ukrainian = Object.entries(texts(await MESSAGES.ru())).filter(([, text]) =>
      /[іїєґ]/i.test(text),
    );
    expect(ukrainian.map(([key]) => key)).toEqual(['Checkout.noCities']);
  });
});
