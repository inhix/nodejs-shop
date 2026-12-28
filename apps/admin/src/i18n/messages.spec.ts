import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';

import { STAFF_LANGUAGES } from './languages';
import type { StaffLanguage } from './languages';
import { MESSAGES } from './messages';

/** Every message by its key path, such as `Shell.menu`. */
function texts(messages: object, prefix = ''): Record<string, string> {
  return Object.fromEntries(
    Object.entries(messages as Record<string, unknown>).flatMap(([key, value]) =>
      typeof value === 'object' && value !== null
        ? Object.entries(texts(value, `${prefix}${key}.`))
        : [[`${prefix}${key}`, String(value)]],
    ),
  );
}

const inLanguage = async (language: StaffLanguage) => texts(await MESSAGES[language]());

/** The names of the values (`{time}`, `{count, plural, …}`) in a message. */
const placeholders = (text: string) =>
  [...new Set([...text.matchAll(/\{(\w+)(?=[,}])/g)].map(([, name]) => name))].sort();

/** What a message names in quotes: most are buttons and sections of the admin. */
const quoted = (text: string) => [...text.matchAll(/«([^»{]+)»/g)].map(([, name = '']) => name);

describe("the admin's messages (#729)", () => {
  // A key missing from a translation is a type error (messages.ts); this also catches extra keys.
  it('has the same keys and values in every language', async () => {
    const uk = await inLanguage('uk');
    for (const language of Object.keys(STAFF_LANGUAGES) as StaffLanguage[]) {
      const other = await inLanguage(language);
      expect(Object.keys(other).sort()).toEqual(Object.keys(uk).sort());
      for (const [key, text] of Object.entries(uk)) {
        expect(placeholders(other[key] ?? ''), key).toEqual(placeholders(text));
      }
    }
  });

  // The two look alike, so a text left in Ukrainian is easily missed.
  it('has no Ukrainian left in Russian, but for what is to be written in Ukrainian', async () => {
    const ukrainian = Object.entries(await inLanguage('ru')).filter(([, text]) =>
      /[іїєґ]/i.test(text),
    );
    expect(ukrainian.map(([key]) => key).sort()).toEqual([
      // The bank's documents are in Ukrainian.
      'OrderActions.record_refund.purpose.goods',
      'OrderActions.record_refund.purpose.order',
      // Examples for fields that hold the shop's Ukrainian texts.
      'ProductPhotos.altHint',
      'VariantForm.colorHint',
    ]);
  });

  // "Press «Сохранить»" helps nobody when the button says something else.
  it('names buttons and sections in Russian as they are called there', async () => {
    const uk = await inLanguage('uk');
    const ru = await inLanguage('ru');
    const names = new Set(Object.values(uk));
    const translated = new Set(Object.values(ru));
    const wrong = Object.entries(uk).flatMap(([key, text]) => {
      const inRussian = quoted(ru[key] ?? '');
      return quoted(text).flatMap((name, index) =>
        names.has(name) && !translated.has(inRussian[index] ?? '') ? [key] : [],
      );
    });
    expect(wrong).toEqual([]);
  });

  it('counts in Russian', async () => {
    const t = createTranslator({ locale: 'ru', messages: await MESSAGES.ru() });
    expect([1, 3, 5, 21].map((count) => t('Reports.orders', { count }))).toEqual([
      '1 заказ',
      '3 заказа',
      '5 заказов',
      '21 заказ',
    ]);
  });
});
