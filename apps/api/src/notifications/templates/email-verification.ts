import type { Locale } from '@shop/contracts';

import { escapeHtml, htmlLayout } from './format.js';
import type { RenderedEmail } from './format.js';

export interface EmailVerificationInput {
  readonly locale: Locale;
  readonly firstName: string;
  /** `{STOREFRONT_URL}/verify-email#token=…`: the token never reaches a server log. */
  readonly verifyUrl: string;
}

const TEXT = {
  uk: {
    subject: 'Підтвердіть свою електронну пошту',
    greeting: (name: string) => `Вітаємо, ${name}!`,
    body: 'Щоб підтвердити, що це ваша адреса, перейдіть за посиланням:',
    button: 'Підтвердити пошту',
    expiry: 'Посилання діє 24 години.',
    ignore: 'Якщо ви не реєструвалися в нашому магазині, просто проігноруйте цей лист.',
  },
  en: {
    subject: 'Confirm your email address',
    greeting: (name: string) => `Hello, ${name}!`,
    body: 'To confirm this address is yours, follow the link:',
    button: 'Confirm email',
    expiry: 'The link works for 24 hours.',
    ignore: 'If you did not sign up at our shop, just ignore this email.',
  },
} as const;

/** The verification email (`user.verification_requested`, #267). */
export function renderEmailVerification(input: EmailVerificationInput): RenderedEmail {
  const t = TEXT[input.locale];
  const text = [
    t.greeting(input.firstName),
    '',
    t.body,
    input.verifyUrl,
    '',
    t.expiry,
    t.ignore,
  ].join('\n');
  const html = htmlLayout(
    input.locale,
    t.subject,
    `<p>${escapeHtml(t.greeting(input.firstName))}</p>
<p>${escapeHtml(t.body)}</p>
<p><a href="${escapeHtml(input.verifyUrl)}">${escapeHtml(t.button)}</a></p>
<p>${escapeHtml(t.expiry)}</p>
<p>${escapeHtml(t.ignore)}</p>`,
  );
  return { subject: t.subject, text, html };
}
