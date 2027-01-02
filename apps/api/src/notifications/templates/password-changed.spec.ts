import { LOCALES } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import { TEST_FRAME } from '../../../test/support/email-frame.js';
import { renderPasswordChanged } from './password-changed.js';

describe('password changed email', () => {
  const input = {
    frame: TEST_FRAME,
    locale: 'uk' as const,
    firstName: 'Олена',
    change: 'changed' as const,
    at: '2026-12-24T16:30:00.000Z',
    newPasswordUrl: 'https://shop.example.ua/reset-password',
  };

  it('says what happened and when, and what to do if it was not you', () => {
    const email = renderPasswordChanged(input);
    expect(email.subject).toBe('Ваш пароль змінено');
    expect(email.text).toContain('Вітаємо, Олена!');
    expect(email.text).toContain('24.12.2026, 18:30 (Київ)');
    expect(email.text).toContain('Якщо це були не ви');
    expect(email.text).toContain('https://shop.example.ua/reset-password');
    expect(email.html).toContain('href="https://shop.example.ua/reset-password"');
  });

  it('tells a reset by link from a change in the account, in every language', () => {
    const texts = LOCALES.flatMap((locale) =>
      (['changed', 'reset'] as const).map(
        (change) => renderPasswordChanged({ ...input, locale, change }).text,
      ),
    );
    expect(new Set(texts).size).toBe(2 * LOCALES.length);
  });

  it('escapes the name in the HTML part', () => {
    const email = renderPasswordChanged({ ...input, firstName: '<i>Олена</i>' });
    expect(email.html).toContain('&lt;i&gt;Олена&lt;/i&gt;');
    expect(email.html).not.toContain('<i>Олена');
  });
});
