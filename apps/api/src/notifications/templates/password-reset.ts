import type { Locale } from '@shop/contracts';

import { escapeHtml, htmlLayout } from './format.js';
import type { RenderedEmail } from './format.js';

export interface PasswordResetInput {
  readonly locale: Locale;
  readonly firstName: string;
  /** `{STOREFRONT_URL}/reset-password#token=…`: the token never reaches a server log. */
  readonly resetUrl: string;
}

const TEXT = {
  uk: {
    subject: 'Відновлення пароля',
    greeting: (name: string) => `Вітаємо, ${name}!`,
    body: 'Ми отримали запит на зміну пароля до вашого облікового запису. Щоб задати новий пароль, перейдіть за посиланням:',
    button: 'Задати новий пароль',
    expiry: 'Посилання діє одну годину і спрацює лише один раз.',
    ignore:
      'Якщо ви не просили змінити пароль, просто проігноруйте цей лист: пароль залишиться тим самим.',
  },
  en: {
    subject: 'Reset your password',
    greeting: (name: string) => `Hello, ${name}!`,
    body: 'We received a request to change the password of your account. To set a new password, follow the link:',
    button: 'Set a new password',
    expiry: 'The link works for one hour, and only once.',
    ignore:
      'If you did not ask to change your password, just ignore this email: it stays the same.',
  },
} as const;

/** The password reset email (`user.password_reset_requested`). */
export function renderPasswordReset(input: PasswordResetInput): RenderedEmail {
  const t = TEXT[input.locale];
  const text = [
    t.greeting(input.firstName),
    '',
    t.body,
    input.resetUrl,
    '',
    t.expiry,
    t.ignore,
  ].join('\n');
  const html = htmlLayout(
    input.locale,
    t.subject,
    `<p>${escapeHtml(t.greeting(input.firstName))}</p>
<p>${escapeHtml(t.body)}</p>
<p><a href="${escapeHtml(input.resetUrl)}">${escapeHtml(t.button)}</a></p>
<p>${escapeHtml(t.expiry)}</p>
<p>${escapeHtml(t.ignore)}</p>`,
  );
  return { subject: t.subject, text, html };
}
