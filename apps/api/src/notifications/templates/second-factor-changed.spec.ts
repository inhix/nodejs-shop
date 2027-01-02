import { LOCALES } from '@shop/contracts';
import { describe, expect, it } from 'vitest';

import { TEST_FRAME } from '../../../test/support/email-frame.js';
import { SECOND_FACTOR_CHANGES } from '../../users/users.events.js';
import { renderSecondFactorChanged } from './second-factor-changed.js';

describe('second factor email', () => {
  const input = {
    frame: TEST_FRAME,
    locale: 'uk' as const,
    firstName: 'Олена',
    change: 'enabled' as const,
    at: '2026-12-24T16:30:00.000Z',
    newPasswordUrl: 'https://shop.example.ua/reset-password',
  };

  it('says what happened and when, and what to do if it was not you', () => {
    const email = renderSecondFactorChanged(input);
    expect(email.subject).toBe('Двоетапний вхід увімкнено');
    expect(email.text).toContain('Вітаємо, Олена!');
    expect(email.text).toContain('24.12.2026, 18:30 (Київ)');
    expect(email.text).toContain('Якщо це були не ви');
    expect(email.text).toContain('https://shop.example.ua/reset-password');
    expect(email.html).toContain('href="https://shop.example.ua/reset-password"');
  });

  it('has its own subject for every change, in every language', () => {
    const subjects = LOCALES.flatMap((locale) =>
      SECOND_FACTOR_CHANGES.map(
        (change) => renderSecondFactorChanged({ ...input, locale, change }).subject,
      ),
    );
    expect(new Set(subjects).size).toBe(LOCALES.length * SECOND_FACTOR_CHANGES.length);
  });

  it('escapes the name in the HTML part', () => {
    const email = renderSecondFactorChanged({ ...input, firstName: '<i>Олена</i>' });
    expect(email.html).toContain('&lt;i&gt;Олена&lt;/i&gt;');
    expect(email.html).not.toContain('<i>Олена');
  });
});
