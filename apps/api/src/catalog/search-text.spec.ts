import { describe, expect, it } from 'vitest';

import { countableSearch } from './search-text.js';

describe('countableSearch', () => {
  it('gives one spelling to the same search', () => {
    expect(countableSearch('  ЛЬОН \t Білий ')).toBe('льон білий');
    // «й» may arrive as «и» with a combining breve.
    expect(countableSearch('синий'.normalize('NFD'))).toBe('синий');
  });

  it('writes the three apostrophes the same way, as search reads them', () => {
    for (const q of ["м'яка", 'м’яка', 'мʼяка']) expect(countableSearch(q)).toBe("м'яка");
  });

  it.each(['льон 150 см', 'cotton', '100% бавовна', 'сатин 220'])('keeps "%s"', (q) => {
    expect(countableSearch(q)).toBe(q);
  });

  it.each([
    ['an email', 'olena@example.com'],
    ['a phone', '+380 50 123-45-67'],
    ['a phone among words', 'олена 0501234567'],
    ['an order number', 'замовлення 100001'],
    ['a link', 'https://example.com/lon'],
    ['a link without a scheme', 'www.example.com'],
    ['digits alone', '150'],
    ['one letter', ' л '],
    ['a long text', 'льон '.repeat(20)],
  ])('refuses %s', (_case, q) => {
    expect(countableSearch(q)).toBeNull();
  });
});
