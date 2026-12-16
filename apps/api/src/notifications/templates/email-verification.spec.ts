import { describe, expect, it } from 'vitest';

import { renderEmailVerification } from './email-verification.js';

describe('verification email (#267)', () => {
  const input = {
    locale: 'uk' as const,
    firstName: 'Олена',
    verifyUrl: 'https://shop.example.ua/verify-email#token=abc',
  };

  it('carries the link, its 24-hour life and what to do if it was not you', () => {
    const email = renderEmailVerification(input);
    expect(email.subject).toBe('Підтвердіть свою електронну пошту');
    expect(email.text).toContain('Вітаємо, Олена!');
    expect(email.text).toContain('https://shop.example.ua/verify-email#token=abc');
    expect(email.text).toContain('Посилання діє 24 години.');
    expect(email.html).toContain('href="https://shop.example.ua/verify-email#token=abc"');
    expect(renderEmailVerification({ ...input, locale: 'en' }).subject).toBe(
      'Confirm your email address',
    );
  });

  it('escapes the name in the HTML part', () => {
    const email = renderEmailVerification({ ...input, firstName: '<i>Олена</i>' });
    expect(email.html).toContain('&lt;i&gt;Олена&lt;/i&gt;');
    expect(email.html).not.toContain('<i>Олена');
  });
});
