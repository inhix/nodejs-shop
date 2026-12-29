import { describe, expect, it } from 'vitest';

import {
  pageTextProblem,
  pageVersionParamsSchema,
  saveContactDetailsRequestSchema,
  saveTextPageRequestSchema,
} from './pages.js';

const save = (uk: object, more: object = {}) =>
  saveTextPageRequestSchema.safeParse({ version: 1, texts: { uk }, ...more });

describe('a page of the footer (#734)', () => {
  it('takes the seller’s details by name, and nothing else in braces', () => {
    expect(pageTextProblem('Пишіть на {{sellerEmail}}, {{sellerName}}')).toBeUndefined();
    for (const text of ['{{sellerFax}}', '{{ sellerName }}', '{{sellerName}', '{{#analytics}}']) {
      expect(pageTextProblem(text), text).toBe('placeholder');
      expect(save({ title: 'Контакти', text }).success, text).toBe(false);
    }
  });

  it('takes a known detail in the title too, and no other', () => {
    const text = 'Текст';
    expect(save({ title: 'Договір {{sellerName}}', text }).success).toBe(true);
    expect(save({ title: 'Договір {{sellerFax}}', text }).success).toBe(false);
  });

  it('takes no images', () => {
    const text = '![Карта](texts/01890f3e-0000-7000-8000-000000000000-800x600.webp)';
    expect(pageTextProblem(text)).toBe('image');
    expect(save({ title: 'Контакти', text }).success).toBe(false);
  });

  it('needs the title and the text of every language it names, Ukrainian always', () => {
    const page = { title: 'Контакти', text: 'Текст' };
    expect(save(page).data).toMatchObject({ checked: [] });
    expect(save({ ...page, text: ' ' }).success).toBe(false);
    expect(save(page, { texts: { uk: page, en: { title: 'Contacts' } } }).success).toBe(false);
    expect(save(page, { texts: { en: page } }).success).toBe(false);
  });

  it('reads a version from the address as a whole number', () => {
    const version = (value: string) =>
      pageVersionParamsSchema.safeParse({ page: 'offer', version: value }).data?.version;
    expect(version('12')).toBe(12);
    for (const value of ['0', '1e1', '-1', '99999999999', ''])
      expect(version(value)).toBeUndefined();
  });

  it('needs an email that is one', () => {
    const details = { version: 1, phone: '0501234567', hours: { uk: 'Пн–Пт' } };
    const parse = (email: string) =>
      saveContactDetailsRequestSchema.safeParse({ ...details, email }).success;
    expect(parse('shop@example.com')).toBe(true);
    expect(parse('shop')).toBe(false);
  });
});
