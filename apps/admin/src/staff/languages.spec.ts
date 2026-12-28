import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import messages from '../../messages/uk.json';
import { EXTRA_LIST } from '../products/extra-rows-field';
import { InLanguage, LanguageTabs, Original } from './language-tabs';
import { lacksUkrainian, languageOf, languagesOf, textFrom, untranslated } from './languages';

const row = (labelUk: string, valueUk: string, labelEn = '', valueEn = '') => ({
  labelUk,
  valueUk,
  labelEn,
  valueEn,
});

describe('the languages of a form (#722)', () => {
  it('counts the texts that have Ukrainian but no translation', () => {
    const texts = {
      nameUk: 'Льон',
      nameEn: 'Linen',
      nameRu: '',
      descriptionUk: 'Легкий',
      descriptionEn: ' ',
      descriptionRu: '',
      careUk: '',
      careEn: '',
      slug: 'lon',
      extra: JSON.stringify([
        row('Плетіння', 'саржеве', 'Weave'),
        row('Країна', ''),
        row('Усадка', '5%', 'Shrinkage', '5%'),
      ]),
    };
    expect(untranslated(texts, 'uk', EXTRA_LIST)).toBe(0);
    expect(untranslated(texts, 'en')).toBe(1);
    // The description, a value, and a name.
    expect(untranslated(texts, 'en', EXTRA_LIST)).toBe(3);
    // Every text that has Ukrainian: two alone, and five in the rows.
    expect(untranslated(texts, 'ru', EXTRA_LIST)).toBe(7);
  });

  it('knows which language a refused field is in', () => {
    expect(
      ['nameUk', 'seoTitleEn', 'seoTitleRu', 'slug', 'extra'].map((name) => languageOf(name)),
    ).toEqual(['uk', 'en', 'ru', undefined, undefined]);
    expect(languageOf('extra', EXTRA_LIST)).toBe('uk');
    expect(languagesOf({ slug: 'x', nameEn: 'x', nameUk: 'x' })).toEqual(['uk', 'en']);
    expect(languagesOf(undefined)).toEqual([]);
  });

  it('sends what was typed in each language, and Ukrainian even when it is empty', () => {
    const typed = { nameUk: '', nameEn: ' ', nameRu: 'Лён' };
    expect(textFrom(typed, 'name')).toEqual({ uk: '', ru: 'Лён' });
    expect(lacksUkrainian(typed, 'name')).toBe(true);
    expect(lacksUkrainian({ ...typed, nameRu: '', nameEn: '' }, 'name')).toBe(false);
    expect(lacksUkrainian({ ...typed, nameUk: 'Льон' }, 'name')).toBe(false);
  });
});

describe('LanguageTabs', () => {
  const values = { nameUk: 'Льон', nameEn: '' };
  const parts = [
    createElement(InLanguage, { key: 1, language: 'uk', children: 'українське' }),
    createElement(InLanguage, {
      key: 2,
      language: 'en',
      children: createElement(Original, { name: 'name' }),
    }),
  ];
  const show = (tabs: boolean) =>
    renderToStaticMarkup(
      createElement(NextIntlClientProvider, {
        locale: 'uk',
        messages,
        children: tabs
          ? createElement(LanguageTabs, { values, answer: {}, children: parts })
          : parts,
      }),
    );

  it('starts with Ukrainian, and keeps the hidden language in the form', () => {
    const shown = show(true);
    expect(shown).toMatch(/aria-pressed="true"[^>]*>Українська</);
    expect(shown).toContain('1 без перекладу');
    expect(shown).toMatch(/<div class="[^"]*">українське/);
    expect(shown).toMatch(/<div hidden="" class="[^"]*"><p[^>]*>Українською: Льон/);
  });

  it('shows every language in a form without tabs', () => {
    const shown = show(false);
    expect(shown).not.toContain('hidden');
    expect(shown).not.toContain('Українською: Льон');
  });
});
