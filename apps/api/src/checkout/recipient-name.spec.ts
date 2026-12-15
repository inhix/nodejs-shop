import { describe, expect, it } from 'vitest';

import { recipientName } from './recipient-name.js';

describe('recipientName (#245)', () => {
  it.each([
    ['Коваль', 'Коваль'],
    ['Ґудзь', 'Ґудзь'],
    ['Єлизавета', 'Єлизавета'],
    ['Іваненко-Їжакевич', 'Іваненко-Їжакевич'],
    ['Кам’янська', "Кам'янська"],
    ['Камʼянська', "Кам'янська"],
    ['Кам`янська', "Кам'янська"],
    ["Кам'янська", "Кам'янська"],
    ['  Ольга   Марія  ', 'Ольга Марія'],
  ])('accepts %j as %j', (input, stored) => {
    expect(recipientName(input)).toBe(stored);
  });

  it.each([
    'Kovalenko',
    'Коваlenko',
    'Эдуард',
    'Сёмина',
    'Подъячев',
    'Рыбак',
    'Петро2',
    '-Коваль',
    'Коваль-',
    "'Коваль",
    "Кам''янська",
    'Кам- янська',
    '',
    '   ',
  ])('refuses %j', (input) => {
    expect(recipientName(input)).toBeUndefined();
  });
});
