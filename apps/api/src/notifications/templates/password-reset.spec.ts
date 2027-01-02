import { describe, expect, it } from 'vitest';

import { TEST_FRAME } from '../../../test/support/email-frame.js';
import { renderPasswordReset } from './password-reset.js';

describe('password reset email', () => {
  const input = {
    frame: TEST_FRAME,
    locale: 'uk' as const,
    firstName: 'Олена',
    resetUrl: 'https://shop.example.ua/reset-password#token=abc',
  };

  it('carries the link, its one-hour life and what to do if it was not you', () => {
    const email = renderPasswordReset(input);
    expect(email.subject).toBe('Відновлення пароля');
    expect(email.text).toContain('Вітаємо, Олена!');
    expect(email.text).toContain('https://shop.example.ua/reset-password#token=abc');
    expect(email.text).toContain('Посилання діє одну годину');
    expect(email.text).toContain('проігноруйте цей лист');
    expect(email.html).toContain('href="https://shop.example.ua/reset-password#token=abc"');
    const english = renderPasswordReset({ ...input, locale: 'en' });
    expect(english.subject).toBe('Reset your password');
    expect(english.text).toContain('The link works for one hour, and only once.');
  });

  it('says that the old password ended, when an administrator removed the second factor', () => {
    const email = renderPasswordReset({ ...input, reason: 'second_factor_reset' });
    expect(email.subject).toBe('Задайте новий пароль');
    expect(email.text).toContain('старий пароль більше не діє');
    expect(email.text).toContain(input.resetUrl);
    // It did not stay the same, and the email must not be ignored.
    expect(email.text).not.toContain('проігноруйте');
  });

  it('escapes the name in the HTML part', () => {
    const email = renderPasswordReset({ ...input, firstName: '<i>Олена</i>' });
    expect(email.html).toContain('&lt;i&gt;Олена&lt;/i&gt;');
    expect(email.html).not.toContain('<i>Олена');
  });
});
