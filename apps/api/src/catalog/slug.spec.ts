import { slugSchema } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import { slugify, transliterate } from './slug.js';

describe('transliterate (KMU 2010)', () => {
  // Examples from the resolution's own table.
  it.each([
    ['Алушта', 'alushta'],
    ['Згорани', 'zghorany'],
    ['Розгон', 'rozghon'],
    ['Єнакієве', 'yenakiieve'],
    ['Їжакевич', 'yizhakevych'],
    ['Кадиївка', 'kadyivka'],
    ['Йосипівка', 'yosypivka'],
    ['Стрий', 'stryi'],
    ['Юрій', 'yurii'],
    ['Яготин', 'yahotyn'],
    ['Костянтин', 'kostiantyn'],
    ['Щербухи', 'shcherbukhy'],
    ['Ґалаґан', 'galagan'],
    ['Знам’янка', 'znamianka'],
    ['Феодосія', 'feodosiia'],
  ])('%s -> %s', (name, expected) => {
    expect(transliterate(name)).toBe(expected);
  });
});

describe('slugify', () => {
  it.each([
    ['Жіноче взуття', 'zhinoche-vzuttia'],
    ['  Сумки & рюкзаки  ', 'sumky-riukzaky'],
    ['iPhone 17 Pro', 'iphone-17-pro'],
    ['Дитячі товари — 0+', 'dytiachi-tovary-0'],
  ])('%j -> %s', (name, expected) => {
    expect(slugify(name)).toBe(expected);
    expect(slugSchema.safeParse(slugify(name)).success).toBe(true);
  });

  it.each([
    ['Кава Café Noir', 'kava-cafe-noir'],
    ['Crème brûlée', 'creme-brulee'],
    ['Чёрный', 'chernyi'],
    ['Объём', 'obem'],
    ['Эко сумка', 'eko-sumka'],
  ])('keeps accented and Russian letters: %j -> %s (#111)', (name, expected) => {
    expect(slugify(name)).toBe(expected);
  });

  it('strips accents only after the Ukrainian rules, so «й» and «ї» keep theirs (#111)', () => {
    expect(slugify('Стрий')).toBe('stryi');
    expect(slugify('Їжак')).toBe('yizhak');
  });

  it('is empty when nothing can be kept', () => {
    expect(slugify('— !!! —')).toBe('');
  });

  it('stays within 100 characters and never ends on a hyphen', () => {
    const slug = slugify(`${'дуже '.repeat(30)}довга назва`);
    expect(slug.length).toBeLessThanOrEqual(100);
    expect(slugSchema.safeParse(slug).success).toBe(true);
  });
});
