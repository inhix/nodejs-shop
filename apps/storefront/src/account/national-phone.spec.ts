import { describe, expect, it } from 'vitest';

import { formatPhoneEdit, nationalPhone } from './national-phone';

describe('nationalPhone', () => {
  it.each([
    '+380501234567',
    '380501234567',
    '+38 (050) 123-45-67',
    '050 123 45 67',
    '0501234567',
    '501234567',
    ' 50 123 45 67 ',
    '+380 050 123 45 67',
  ])('shows %j as 50 123 45 67', (value) => {
    expect(nationalPhone(value)).toBe('50 123 45 67');
  });

  it.each([
    ['', ''],
    // Not whole yet.
    ['050 12', '50 12'],
    ['+380', ''],
    // Another country, and text: kept for the API to refuse.
    ['+48 512 345 678', '+48 512 345 678'],
    ['call me', 'call me'],
  ])('shows %j as %j', (value, shown) => {
    expect(nationalPhone(value)).toBe(shown);
  });

  it('keeps a number that only starts with the digits of the code', () => {
    expect(nationalPhone('380 123 456')).toBe('38 012 34 56');
  });
});

describe('formatPhoneEdit', () => {
  /** `|` marks the caret. */
  const edit = (typed: string, forward = false) => {
    const [before = '', after = ''] = typed.split('|');
    const result = formatPhoneEdit(before + after, before.length, forward);
    return `${result.value.slice(0, result.caret)}|${result.value.slice(result.caret)}`;
  };

  it('groups the number digit by digit', () => {
    let shown = '';
    const steps = Array.from('0501234567').map((digit) => {
      shown = formatPhoneEdit(shown + digit, shown.length + 1).value;
      return shown;
    });
    expect(steps).toEqual([
      ...['', '5', '50', '50 1', '50 12', '50 123'],
      ...['50 123 4', '50 123 45', '50 123 45 6', '50 123 45 67'],
    ]);
  });

  it.each([
    ['a digit typed in the middle', '50 19|23 45 6', '50 19|2 34 56'],
    ['a digit deleted in the middle', '50 1|3 45 67', '50 1|34 56 7'],
    ['Backspace on a space, so the next one deletes the digit', '50|123 45 67', '50| 123 45 67'],
    ['a pasted code', '+380501234567|', '50 123 45 67|'],
    ['nothing to change', '50 1|23', '50 1|23'],
    ['another country', '+48 5|12', '+48 5|12'],
  ])('keeps the caret after %s', (_name, typed, shown) => {
    expect(edit(typed)).toBe(shown);
  });

  it('steps over a space with the Delete key', () => {
    expect(edit('50|123 45 67', true)).toBe('50 |123 45 67');
  });
});
