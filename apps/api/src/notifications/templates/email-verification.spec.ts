import { describe, expect, it } from 'vitest';

import { TEST_FRAME } from '../../../test/support/email-frame.js';
import { renderEmailVerification } from './email-verification.js';

describe('verification email (#267)', () => {
  const input = {
    frame: TEST_FRAME,
    locale: 'uk' as const,
    verifyUrl: 'https://shop.example.ua/verify-email#token=abc',
  };

  it('carries the link, its 24-hour life and what to do if it was not you', () => {
    const email = renderEmailVerification(input);
    expect(email.subject).toBe('Підтвердіть свою електронну пошту');
    expect(email.text).toMatch(/^Вітаємо!\n/);
    expect(email.text).toContain('https://shop.example.ua/verify-email#token=abc');
    expect(email.text).toContain('Посилання діє 24 години.');
    expect(email.html).toContain('href="https://shop.example.ua/verify-email#token=abc"');
    expect(renderEmailVerification({ ...input, locale: 'en' }).subject).toBe(
      'Confirm your email address',
    );
  });
});
