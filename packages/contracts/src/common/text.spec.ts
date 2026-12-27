import { describe, expect, it } from 'vitest';

import { newPersonNameSchema, personNameSchema } from '../users/users.js';
import { MAX_TEXT_IMAGES } from './text-images.js';
import { localizedLongTextInputSchema, localizedTextInputSchema } from './localized-text.js';
import { httpUrlSchema } from './text.js';

// Names and titles are shown to staff, in emails and on receipts (#128, Q3).
describe('names and texts', () => {
  it.each([
    ['a NUL', 'Оле\u0000на'],
    ['an escape', 'Олена\u001b[31m'],
    ['a right-to-left override', '‮Олена'],
    ['only a zero-width space', '​'],
    ['a zero-width space inside', 'Оле​на'],
    ['a line break', 'Олена\nКоваль'],
  ])('refuse %s in a name or a title', (_case, text) => {
    expect(personNameSchema.safeParse(text).success).toBe(false);
    expect(localizedTextInputSchema.safeParse({ uk: text }).success).toBe(false);
  });

  it.each([
    ['an apostrophe', 'Мар’яна'],
    ['a hyphen and accents', 'Анна-Марія Café'],
    ['a plain emoji', 'Кросівки 👟'],
  ])('accept %s', (_case, text) => {
    expect(personNameSchema.safeParse(text).success).toBe(true);
    expect(localizedTextInputSchema.safeParse({ uk: text }).success).toBe(true);
  });

  it('refuse a zero-width joiner in one line, so no name can be made of joiners alone', () => {
    expect(personNameSchema.safeParse('‍').success).toBe(false);
    expect(localizedTextInputSchema.safeParse({ uk: 'Кросівки 👩‍💻' }).success).toBe(false);
  });

  it('keep line breaks, tabs and joined emoji in long text, and refuse the rest', () => {
    expect(
      localizedLongTextInputSchema.safeParse({ uk: 'Рядок 1\nРядок 2\r\n\tпункт 👩‍💻' }).success,
    ).toBe(true);
    expect(localizedLongTextInputSchema.safeParse({ uk: 'Опис ‮текст' }).success).toBe(false);
    expect(localizedLongTextInputSchema.safeParse({ uk: 'Опис\u0000' }).success).toBe(false);
  });
});

// They stand in the shop's emails, so they carry no link and no phone number (#476 U4).
describe('names of new accounts', () => {
  it.each([
    'Олена',
    "Мар'яна",
    'Мар’яна',
    'Лук\u02bcян',
    'Анна-Марія',
    'Нечуй-Левицький',
    'Ґалаґан Їжакевич',
    'Ёлкин',
    'José María',
    "O'Neill",
    'Łukasz Żółć',
    'Nguyễn',
    // Typed on a Mac or an iPhone, letters can come apart from their accents.
    'Андрій'.normalize('NFD'),
  ])('accept %j', (name) => {
    expect(newPersonNameSchema.safeParse(name).success).toBe(true);
  });

  it.each([
    'evil.example',
    'https://evil.example/a',
    'evil。example',
    'evil․example',
    'name@evil.example',
    'Олена 0501234567',
    'www:evil',
    'Олена 👟',
    "-'-",
  ])('refuse %j', (name) => {
    expect(newPersonNameSchema.safeParse(name).success).toBe(false);
  });
});

describe('httpUrlSchema', () => {
  it('accepts only http and https', () => {
    expect(httpUrlSchema.safeParse('https://cdn.example.com/a.webp').success).toBe(true);
    expect(httpUrlSchema.safeParse('http://127.0.0.1:8333/media/a.webp').success).toBe(true);
    for (const url of ['javascript:alert(1)', 'data:text/html,x', 'ftp://example.com/a']) {
      expect(httpUrlSchema.safeParse(url).success, url).toBe(false);
    }
  });
});

describe('images in texts (#636)', () => {
  const image = (alt = 'Льон') =>
    `![${alt}](texts/019b5e6a-1111-7222-8333-444455556666-1200x800.jpg)`;
  const accepts = (uk: string, en?: string) =>
    localizedLongTextInputSchema.safeParse({ uk, en }).success;

  it('are up to ten in each language', () => {
    const most = Array.from({ length: MAX_TEXT_IMAGES }, () => image()).join('\n\n');
    expect(accepts(most, most)).toBe(true);
    expect(accepts(`${most}\n\n${image()}`)).toBe(false);
    expect(accepts('Опис', `${most}${image()}`)).toBe(false);
  });

  it('each have a description', () => {
    expect(accepts(image(''))).toBe(false);
    expect(accepts(`${image()}\n\n${image('  ')}`)).toBe(false);
  });
});
