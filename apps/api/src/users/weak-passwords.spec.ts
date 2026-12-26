import { PASSWORD_MIN_LENGTH } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import { COMMON_PASSWORDS } from './common-passwords.js';
import { isWeakPassword } from './weak-passwords.js';

describe('isWeakPassword', () => {
  it.each(['12345678', 'password', 'PassWord', 'iloveyou', '1q2w3e4r'])(
    'refuses %s, one of the most used',
    (password) => {
      expect(isWeakPassword(password)).toBe(true);
    },
  );

  it.each(['Магазин2026', 'тканини!!!', '2026_Fabrics', 'Пароль12345', 'admin-2026'])(
    'refuses %s, a word anyone would guess here',
    (password) => {
      expect(isWeakPassword(password)).toBe(true);
    },
  );

  it.each(['магазин зелених парасольок', 'correct horse battery staple', '7391 2846 5520'])(
    'accepts %s',
    (password) => {
      expect(isWeakPassword(password)).toBe(false);
    },
  );

  it('knows 5,000 passwords, none too short to be chosen anyway', () => {
    const list = COMMON_PASSWORDS.trim().split(/\s+/);
    expect(new Set(list).size).toBe(5_000);
    expect(list.every((entry) => entry.length >= PASSWORD_MIN_LENGTH)).toBe(true);
    expect(list.every((entry) => entry === entry.toLowerCase())).toBe(true);
  });
});
